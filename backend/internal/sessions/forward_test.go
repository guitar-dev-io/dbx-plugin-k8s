package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/eryajf/dbx-plugin-k8s/internal/kube"
	core "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/intstr"
)

func TestParseForwardPorts(t *testing.T) {
	got, err := parseForwardPorts([]string{"8080", "0:80", "9000:9001"})
	if err != nil {
		t.Fatal(err)
	}
	want := []portPair{{0, 8080}, {0, 80}, {9000, 9001}}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("port %d: got %+v want %+v", i, got[i], want[i])
		}
	}
	for _, bad := range []string{"a", "1:2:3", "70000:80", "80:0", "-1:80"} {
		if _, err := parseForwardPorts([]string{bad}); err == nil {
			t.Fatalf("%q should be rejected", bad)
		}
	}
}

// Reconnects reuse the previously bound local port, so the rebuilt spec must
// carry it while Service ports are still mapped to the Pod target port.
func TestPodPortsKeepsLocalAndMapsServiceTarget(t *testing.T) {
	svc := &core.Service{Spec: core.ServiceSpec{Ports: []core.ServicePort{
		{Port: 80, Protocol: core.ProtocolTCP, TargetPort: intstr.FromString("http")},
	}}}
	pod := &core.Pod{Spec: core.PodSpec{Containers: []core.Container{
		{Ports: []core.ContainerPort{{Name: "http", ContainerPort: 8080}}},
	}}}
	got, err := podPorts([]portPair{{local: 54321, remote: 80}}, pod, svc)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0] != "54321:8080" {
		t.Fatalf("got %v", got)
	}
	if _, err := podPorts([]portPair{{remote: 81}}, pod, svc); err == nil {
		t.Fatal("unknown service port should fail")
	}
}

// fakeDialer never connects, like an unreachable API server.
type fakeDialer struct{ err error }

func (d fakeDialer) Dial(...string) (httpstream.Connection, string, error) { return nil, "", d.err }

func TestCloseConnectionStopsOnlyThatConnectionsForwards(t *testing.T) {
	m := New()
	defer m.Close()
	mine, err := m.open(context.Background(), "a", "port-forward")
	if err != nil {
		t.Fatal(err)
	}
	other, _ := m.open(context.Background(), "b", "port-forward")
	logs, _ := m.open(context.Background(), "a", "logs")

	m.CloseConnection("a")

	for name, s := range map[string]*session{"forward": mine, "logs": logs} {
		if s.ctx.Err() == nil {
			t.Fatalf("%s session of the disconnected connection kept running", name)
		}
		s.mu.Lock()
		closed := s.closed
		s.mu.Unlock()
		if !closed {
			t.Fatalf("%s session not marked closed", name)
		}
	}
	if other.ctx.Err() != nil {
		t.Fatal("forward of another connection was closed")
	}
	if _, err := m.get("a", mine.id); err == nil {
		t.Fatal("closed forward is still listed")
	}
	out, _ := m.Handle(context.Background(), nil, "a", "port-forward/list", nil)
	if len(out.([]ForwardInfo)) != 0 {
		t.Fatalf("closed connection still lists forwards: %v", out)
	}
}

func TestClosingManagerStopsRunningForwards(t *testing.T) {
	m := New()
	s, _ := m.open(context.Background(), "a", "port-forward")
	m.Close()
	if s.ctx.Err() == nil {
		t.Fatal("forward survived manager shutdown")
	}
}

func TestRunningForwardSurvivesIdleJanitorButStopRemovesIt(t *testing.T) {
	m := New()
	defer m.Close()
	s, _ := m.open(context.Background(), "a", "port-forward")
	s.mu.Lock()
	s.target = &ForwardTarget{Resource: "pods", Namespace: "ns", Name: "p"}
	s.mu.Unlock()
	out, _ := m.Handle(context.Background(), nil, "a", "port-forward/list", nil)
	rows := out.([]ForwardInfo)
	if len(rows) != 1 || rows[0].Name != "p" || rows[0].Closed {
		t.Fatalf("unexpected list: %+v", rows)
	}
	params, _ := json.Marshal(map[string]string{"sessionId": s.id})
	if _, err := m.Handle(context.Background(), nil, "a", "port-forward/close", params); err != nil {
		t.Fatal(err)
	}
	if s.ctx.Err() == nil {
		t.Fatal("stop did not cancel the forward")
	}
}

// A forward that never comes up reports the failure to the caller and ends,
// rather than retrying forever against a Pod or port that cannot work.
func TestSuperviseForwardReportsFirstFailureAndFinishes(t *testing.T) {
	m := New()
	defer m.Close()
	s, _ := m.open(context.Background(), "a", "port-forward")
	pod := &core.Pod{}
	first := make(chan forwardAttempt, 1)
	dial := func(string) httpstream.Dialer { return fakeDialer{err: errors.New("unreachable")} }
	done := make(chan struct{})
	go func() {
		m.superviseForward(nil, s, "pods", "ns", "p", []portPair{{0, 80}}, pod, nil, []string{"0:80"}, dial, first)
		close(done)
	}()
	select {
	case a := <-first:
		if a.err == nil {
			t.Fatal("expected the dial failure to be reported")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no result")
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("supervisor kept retrying a forward that never came up")
	}
	s.mu.Lock()
	closed, msg := s.closed, s.err
	s.mu.Unlock()
	if !closed || msg == "" {
		t.Fatalf("session closed=%v err=%q", closed, msg)
	}
}

func TestSuperviseForwardStopsWhenSessionCancelled(t *testing.T) {
	m := New()
	defer m.Close()
	s, _ := m.open(context.Background(), "a", "port-forward")
	s.cancel()
	first := make(chan forwardAttempt, 1)
	done := make(chan struct{})
	go func() {
		m.superviseForward(nil, s, "pods", "ns", "p", nil, &core.Pod{}, nil, nil, func(string) httpstream.Dialer { return fakeDialer{} }, first)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("supervisor ignored cancellation")
	}
}

func TestParseAutoForwards(t *testing.T) {
	got := ParseAutoForwards(`[
		{"resource":"services","namespace":"a","name":"db","remote":5432,"local":15432,"autoStart":true},
		{"resource":"pods","namespace":"a","name":"off","remote":80,"local":80},
		{"namespace":"a","name":"web","remote":8080,"autoStart":true},
		{"namespace":"","name":"bad","remote":80,"autoStart":true},
		{"namespace":"a","name":"badport","remote":0,"autoStart":true}
	]`)
	want := []AutoForward{{"services", "a", "db", 15432, 5432, ""}, {"pods", "a", "web", 0, 8080, ""}}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("got %+v want %+v", got, want)
	}
	if ParseAutoForwards("not json") != nil || ParseAutoForwards("") != nil {
		t.Fatal("malformed input should yield nothing")
	}
}

func TestAutoStartFallsBackToFreePortAndCountsSuccesses(t *testing.T) {
	m := New()
	defer m.Close()
	var requested []string
	m.openForward = func(_ context.Context, _ *kube.Client, conn string, raw json.RawMessage) (any, error) {
		var p struct {
			Name  string   `json:"name"`
			Ports []string `json:"ports"`
		}
		_ = json.Unmarshal(raw, &p)
		requested = append(requested, p.Name+"="+p.Ports[0])
		if conn != "c" {
			t.Errorf("wrong connection %q", conn)
		}
		switch p.Ports[0] {
		case "9000:80": // pinned port is busy
			return nil, errors.New("address in use")
		case "0:81": // target is gone
			return nil, errors.New("pod not found")
		}
		return nil, nil
	}
	n := m.AutoStart(context.Background(), nil, "c", []AutoForward{
		{"pods", "ns", "busy", 9000, 80, ""},
		{"pods", "ns", "gone", 0, 81, ""},
		{"pods", "ns", "ok", 7000, 82, ""},
	})
	if n != 2 {
		t.Fatalf("started %d, want 2", n)
	}
	want := "busy=9000:80,busy=0:80,gone=0:81,ok=7000:82"
	if got := strings.Join(requested, ","); got != want {
		t.Fatalf("requests %s, want %s", got, want)
	}
}

func TestForContextKeepsOwnAndUnscopedItems(t *testing.T) {
	items := []AutoForward{
		{"pods", "ns", "legacy", 0, 1, ""},
		{"pods", "ns", "a", 0, 2, "ctx-a"},
		{"pods", "ns", "b", 0, 3, "ctx-b"},
	}
	got := ForContext(items, "ctx-a")
	if len(got) != 2 || got[0].Name != "legacy" || got[1].Name != "a" {
		t.Fatalf("got %+v", got)
	}
}

func TestParseAutoForwardsReadsContext(t *testing.T) {
	got := ParseAutoForwards(`[{"namespace":"ns","name":"m","remote":27017,"autoStart":true,"context":"ctx-b"}]`)
	if len(got) != 1 || got[0].Context != "ctx-b" {
		t.Fatalf("got %+v", got)
	}
}

// Switching the active context must leave forwards of the old context running
// while still closing the sessions that follow the active client.
func TestCloseConnectionKeepingForwardsKeepsSelectedForwards(t *testing.T) {
	m := New()
	defer m.Close()
	keptA, _ := m.open(context.Background(), "a", "port-forward")
	keptA.target = &ForwardTarget{Context: "ctx-1"}
	droppedA, _ := m.open(context.Background(), "a", "port-forward")
	droppedA.target = &ForwardTarget{Context: "ctx-2"}
	logs, _ := m.open(context.Background(), "a", "logs")
	other, _ := m.open(context.Background(), "b", "port-forward")

	m.CloseConnectionKeepingForwards("a", func(c string) bool { return c == "ctx-1" })

	if keptA.ctx.Err() != nil {
		t.Fatal("forward of the kept context was closed")
	}
	if droppedA.ctx.Err() == nil || logs.ctx.Err() == nil {
		t.Fatal("forward of the replaced context or a logs session kept running")
	}
	if other.ctx.Err() != nil {
		t.Fatal("another connection was affected")
	}
	if _, err := m.get("a", keptA.id); err != nil {
		t.Fatalf("kept forward is no longer listed: %v", err)
	}
}
