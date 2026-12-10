package sessions

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"time"

	"github.com/eryajf/dbx-plugin-k8s/internal/kube"
)

// AutoForward is one saved forward the user marked "start automatically".
type AutoForward struct {
	Resource  string
	Namespace string
	Name      string
	Local     int
	Remote    int
	// Context is the kubeconfig context the forward was saved for. Empty means
	// it was saved before forwards were tracked per context.
	Context string
}

// ParseAutoForwards reads the UI's saved port-forward list (the "portForwards"
// preference) and returns only the entries flagged autoStart. Malformed JSON or
// entries missing a target are ignored: auto-start must never block a connect.
func ParseAutoForwards(value string) []AutoForward {
	var saved []struct {
		Resource  string `json:"resource"`
		Namespace string `json:"namespace"`
		Name      string `json:"name"`
		Remote    int    `json:"remote"`
		Local     int    `json:"local"`
		AutoStart bool   `json:"autoStart"`
		Context   string `json:"context"`
	}
	if json.Unmarshal([]byte(value), &saved) != nil {
		return nil
	}
	var out []AutoForward
	for _, s := range saved {
		if !s.AutoStart || s.Namespace == "" || s.Name == "" || s.Remote < 1 || s.Remote > 65535 {
			continue
		}
		if s.Resource == "" {
			s.Resource = "pods"
		}
		if s.Local < 0 || s.Local > 65535 {
			s.Local = 0
		}
		out = append(out, AutoForward{s.Resource, s.Namespace, s.Name, s.Local, s.Remote, s.Context})
	}
	return out
}

// ForContext returns the items saved for the given kubeconfig context. Items
// saved before forwards were tracked per context have no context and belong to
// whichever context the connection opens with.
func ForContext(items []AutoForward, context string) []AutoForward {
	var out []AutoForward
	for _, it := range items {
		if it.Context == "" || it.Context == context {
			out = append(out, it)
		}
	}
	return out
}

type forwardOpener func(ctx context.Context, c *kube.Client, connection string, raw json.RawMessage) (any, error)

// AutoStart opens every item, retrying on a free local port when the pinned one
// is taken. It returns how many forwards came up. Failures are logged only.
func (m *Manager) AutoStart(ctx context.Context, c *kube.Client, connection string, items []AutoForward) int {
	open := m.openForward
	if open == nil {
		open = m.forward
	}
	started := 0
	for _, it := range items {
		if ctx.Err() != nil {
			break
		}
		try := func(local int) error {
			raw, _ := json.Marshal(map[string]any{
				"resource": it.Resource, "namespace": it.Namespace, "name": it.Name,
				"ports": []string{fmt.Sprintf("%d:%d", local, it.Remote)},
			})
			cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
			defer cancel()
			_, err := open(cctx, c, connection, raw)
			return err
		}
		err := try(it.Local)
		if err != nil && it.Local != 0 {
			err = try(0)
		}
		if err != nil {
			log.Printf("auto-start port-forward %s/%s/%s: %v", it.Resource, it.Namespace, it.Name, err)
			continue
		}
		started++
	}
	return started
}
