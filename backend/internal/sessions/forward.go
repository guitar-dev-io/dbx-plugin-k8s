package sessions

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/eryajf/dbx-plugin-k8s/internal/kube"
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/spdy"
)

// Reconnect backoff. A port-forward is a long-lived tunnel: the API server,
// proxies or NAT devices may close it, and Pods get rescheduled. The session
// therefore outlives individual tunnels and re-establishes them until the user
// stops it.
const (
	reconnectMinDelay = time.Second
	reconnectMaxDelay = 15 * time.Second
	// A tunnel that stayed up this long is considered healthy, which resets the
	// backoff so a one-off drop reconnects immediately.
	reconnectStableAfter = 30 * time.Second
)

// resolveForwardPod picks the Pod a forward attaches to. Services and
// Deployments resolve to any running Pod behind them, so the lookup is repeated
// on every reconnect to follow rollouts and rescheduled Pods.
func resolveForwardPod(ctx context.Context, c *kube.Client, resource, namespace, name string) (*core.Pod, *core.Service, error) {
	var pod *core.Pod
	var service *core.Service
	switch resource {
	case "pods", "pod":
		v, e := c.Core.CoreV1().Pods(namespace).Get(ctx, name, meta.GetOptions{})
		if e != nil {
			return nil, nil, e
		}
		pod = v
	case "services", "service", "deployments", "deployment":
		var selector string
		if resource == "services" || resource == "service" {
			v, e := c.Core.CoreV1().Services(namespace).Get(ctx, name, meta.GetOptions{})
			if e != nil {
				return nil, nil, e
			}
			service = v
			if len(v.Spec.Selector) == 0 {
				return nil, nil, fmt.Errorf("service has no Pod selector")
			}
			selector = labels.SelectorFromSet(v.Spec.Selector).String()
		} else {
			v, e := c.Core.AppsV1().Deployments(namespace).Get(ctx, name, meta.GetOptions{})
			if e != nil {
				return nil, nil, e
			}
			sel, e := meta.LabelSelectorAsSelector(v.Spec.Selector)
			if e != nil {
				return nil, nil, e
			}
			selector = sel.String()
			if selector == "" {
				return nil, nil, fmt.Errorf("deployment has no Pod selector")
			}
		}
		list, e := c.Core.CoreV1().Pods(namespace).List(ctx, meta.ListOptions{LabelSelector: selector})
		if e != nil {
			return nil, nil, e
		}
		for i := range list.Items {
			candidate := &list.Items[i]
			if candidate.Status.Phase == core.PodRunning && candidate.DeletionTimestamp == nil {
				pod = candidate
				break
			}
		}
		if pod == nil {
			return nil, nil, fmt.Errorf("no running Pod matches resource")
		}
	default:
		return nil, nil, fmt.Errorf("port forwarding supports pods, services and deployments")
	}
	if pod.Status.Phase != core.PodRunning || pod.DeletionTimestamp != nil {
		return nil, nil, fmt.Errorf("Pod is not running")
	}
	return pod, service, nil
}

type portPair struct{ local, remote int }

// parseForwardPorts reads kubectl-style "local:remote" or "remote" specs.
func parseForwardPorts(specs []string) ([]portPair, error) {
	pairs := make([]portPair, 0, len(specs))
	for _, spec := range specs {
		parts := strings.Split(spec, ":")
		if len(parts) > 2 {
			return nil, fmt.Errorf("invalid port %q", spec)
		}
		local := 0
		remoteText := parts[0]
		if len(parts) == 2 {
			n, e := strconv.Atoi(parts[0])
			if e != nil || n < 0 || n > 65535 {
				return nil, fmt.Errorf("invalid local port")
			}
			local = n
			remoteText = parts[1]
		}
		remote, e := strconv.Atoi(remoteText)
		if e != nil || remote < 1 || remote > 65535 {
			return nil, fmt.Errorf("invalid remote port")
		}
		pairs = append(pairs, portPair{local, remote})
	}
	return pairs, nil
}

// podPorts turns user-facing ports into the "local:podPort" specs the Pod
// understands; for Services the Service port is mapped to its target port.
func podPorts(pairs []portPair, pod *core.Pod, service *core.Service) ([]string, error) {
	out := make([]string, 0, len(pairs))
	for _, pair := range pairs {
		remote := pair.remote
		if service != nil {
			found := false
			for _, servicePort := range service.Spec.Ports {
				if int(servicePort.Port) != remote {
					continue
				}
				if servicePort.Protocol != core.ProtocolTCP {
					return nil, fmt.Errorf("port forwarding requires TCP")
				}
				found = true
				if servicePort.TargetPort.Type == intstr.String {
					target := 0
					for _, container := range pod.Spec.Containers {
						for _, port := range container.Ports {
							if port.Name == servicePort.TargetPort.StrVal {
								target = int(port.ContainerPort)
							}
						}
					}
					if target == 0 {
						return nil, fmt.Errorf("named service target port not found")
					}
					remote = target
				} else if servicePort.TargetPort.IntVal != 0 {
					remote = int(servicePort.TargetPort.IntVal)
				}
				break
			}
			if !found {
				return nil, fmt.Errorf("service port %d not found", remote)
			}
		}
		out = append(out, fmt.Sprintf("%d:%d", pair.local, remote))
	}
	return out, nil
}

// Ports use kubectl's local:remote notation. Local zero requests a free port;
// remote ports on Services are translated to their selected Pod target ports.
func (m *Manager) forward(ctx context.Context, c *kube.Client, connection string, raw json.RawMessage) (any, error) {
	var p struct {
		Namespace string   `json:"namespace"`
		Name      string   `json:"name"`
		Resource  string   `json:"resource"`
		Ports     []string `json:"ports"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	if p.Namespace == "" || p.Name == "" || len(p.Ports) == 0 || len(p.Ports) > 16 {
		return nil, fmt.Errorf("namespace, name and 1–16 ports required")
	}
	if p.Resource == "" {
		p.Resource = "pods"
	}
	pairs, err := parseForwardPorts(p.Ports)
	if err != nil {
		return nil, err
	}
	pod, service, err := resolveForwardPod(ctx, c, p.Resource, p.Namespace, p.Name)
	if err != nil {
		return nil, err
	}
	specs, err := podPorts(pairs, pod, service)
	if err != nil {
		return nil, err
	}
	client, cfg, e := streamCore(c)
	if e != nil {
		return nil, e
	}
	transport, upgrader, e := spdy.RoundTripperFor(cfg)
	if e != nil {
		return nil, e
	}
	// The forward holds its client, so it keeps running after the connection
	// switches to another context and replaces the active client.
	c.Retain()
	s, e := m.openWithCleanup(c.Context, connection, "port-forward", func() error { c.Release(); return nil })
	if e != nil {
		c.Release()
		return nil, e
	}
	s.mu.Lock()
	s.target = &ForwardTarget{Resource: p.Resource, Namespace: p.Namespace, Name: p.Name, Pod: pod.Name, Context: c.ContextName, StartedAt: time.Now()}
	s.mu.Unlock()

	dial := func(podName string) httpstream.Dialer {
		url := client.CoreV1().RESTClient().Post().Resource("pods").Namespace(p.Namespace).Name(podName).SubResource("portforward").URL()
		return spdy.NewDialer(upgrader, &http.Client{Transport: transport, Timeout: 30 * time.Second}, http.MethodPost, url)
	}

	first := make(chan forwardAttempt, 1)
	go m.superviseForward(c, s, p.Resource, p.Namespace, p.Name, pairs, pod, service, specs, dial, first)

	// Wait briefly so callers normally get actual bound ports; slow handshakes can
	// be observed through port-forward/list without tying lifetime to this RPC.
	select {
	case a := <-first:
		if a.err != nil {
			m.remove(connection, s.id)
			return nil, a.err
		}
		return s.read(), nil
	case <-time.After(2 * time.Second):
		return s.read(), nil
	case <-ctx.Done():
		return map[string]string{"sessionId": s.id}, nil
	}
}

type forwardAttempt struct{ err error }

// superviseForward keeps one port-forward session connected. Each pass opens a
// tunnel to the current Pod and blocks until it drops; the loop then waits and
// reconnects, re-resolving the Pod (Services/Deployments may have rolled) and
// rebinding the same local ports so URLs the user already copied keep working.
func (m *Manager) superviseForward(
	c *kube.Client, s *session, resource, namespace, name string,
	pairs []portPair, pod *core.Pod, service *core.Service, specs []string,
	dial func(podName string) httpstream.Dialer, first chan<- forwardAttempt,
) {
	delay := reconnectMinDelay
	everUp := false
	reported := false
	report := func(err error) {
		if !reported {
			reported = true
			first <- forwardAttempt{err: err}
		}
	}
	for attempt := 0; ; attempt++ {
		if s.ctx.Err() != nil {
			s.finish(nil)
			return
		}
		var runErr error
		started := time.Now()
		if attempt > 0 {
			// Re-resolve: the previous Pod may be gone or replaced.
			var e error
			pod, service, e = resolveForwardPod(s.ctx, c, resource, namespace, name)
			if e == nil {
				specs, e = podPorts(pairs, pod, service)
			}
			runErr = e
		}
		if runErr == nil {
			s.mu.Lock()
			if s.target != nil {
				s.target.Pod = pod.Name
			}
			s.mu.Unlock()
			runErr = m.runTunnel(s, dial(pod.Name), specs, func(bound []portforward.ForwardedPort) {
				// Pin the local ports so every reconnect rebinds the same ones.
				for i := range pairs {
					if i < len(bound) {
						pairs[i].local = int(bound[i].Local)
					}
				}
				if p, e := podPorts(pairs, pod, service); e == nil {
					specs = p
				}
				everUp = true
				report(nil)
			})
		}
		if s.ctx.Err() != nil {
			s.finish(nil)
			return
		}
		if !everUp {
			// Never came up: surface the failure to the caller instead of retrying
			// forever on, say, a Pod that does not exist or a busy local port.
			report(runErr)
			s.finish(runErr)
			return
		}
		if time.Since(started) >= reconnectStableAfter {
			delay = reconnectMinDelay
		}
		s.setReconnecting(runErr)
		select {
		case <-s.ctx.Done():
			s.finish(nil)
			return
		case <-time.After(delay):
		}
		if delay *= 2; delay > reconnectMaxDelay {
			delay = reconnectMaxDelay
		}
	}
}

// runTunnel opens one tunnel and blocks until it ends. onReady is called with
// the bound local ports once the tunnel accepts connections.
func (m *Manager) runTunnel(s *session, dialer httpstream.Dialer, specs []string, onReady func([]portforward.ForwardedPort)) error {
	// Each tunnel gets its own context so a drop closes its listeners (freeing
	// the local ports for the next attempt) without ending the session.
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	ready := make(chan struct{})
	forwarder, err := portforward.NewOnAddresses(dialer, []string{"127.0.0.1"}, specs, ctx.Done(), ready, s, s)
	if err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- forwarder.ForwardPorts() }()
	select {
	case <-ready:
		bound, err := forwarder.GetPorts()
		if err != nil {
			return err
		}
		s.setReady(bound)
		onReady(bound)
	case err := <-done:
		return err
	case <-ctx.Done():
		return nil
	}
	return <-done
}
