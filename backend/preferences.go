package main

import (
	"encoding/json"
	"github.com/eryajf/dbx-plugin-k8s/internal/kube"
	"github.com/eryajf/dbx-plugin-k8s/internal/sessions"
	dbx "github.com/t8y2/dbx/plugins/sdk/go/dbx-plugin-sdk"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

type preferenceStore struct {
	mu     sync.Mutex
	path   string
	values map[string]map[string]string
}

func (p *plugin) handlePreferences(method string, v map[string]any, raw json.RawMessage) (any, *dbx.PluginError) {
	id, _ := v["connectionId"].(string)
	if strings.TrimSpace(id) == "" {
		return nil, dbx.NewError(-32602, "connectionId is required")
	}
	s := &p.preferences
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.values == nil {
		dir, e := os.UserConfigDir()
		if e != nil {
			return nil, classify(e)
		}
		s.path = filepath.Join(dir, "dbx-plugin-k8s", "preferences.json")
		s.values = map[string]map[string]string{}
		if b, e := os.ReadFile(s.path); e == nil {
			_ = json.Unmarshal(b, &s.values)
		}
	}
	if method == "ui/preferences-set" {
		var q struct {
			Key   string  `json:"key"`
			Value *string `json:"value"`
		}
		if json.Unmarshal(raw, &q) == nil && q.Key != "" {
			if s.values[id] == nil {
				s.values[id] = map[string]string{}
			}
			if q.Value == nil {
				delete(s.values[id], q.Key)
			} else {
				s.values[id][q.Key] = *q.Value
			}
			b, e := json.Marshal(s.values)
			if e != nil {
				return nil, classify(e)
			}
			if e = os.MkdirAll(filepath.Dir(s.path), 0700); e != nil {
				return nil, classify(e)
			}
			f, e := os.CreateTemp(filepath.Dir(s.path), "preferences-*.tmp")
			if e != nil {
				return nil, classify(e)
			}
			name := f.Name()
			defer os.Remove(name)
			if _, e = f.Write(b); e == nil {
				e = f.Sync()
			}
			if ce := f.Close(); e == nil {
				e = ce
			}
			if e == nil {
				e = os.Chmod(name, 0600)
			}
			if e == nil {
				e = os.Rename(name, s.path)
			}
			if e != nil {
				return nil, classify(e)
			}
		}
	}
	return map[string]any{"values": s.values[id]}, nil
}

const contextPreferenceKey = "kubeContext"

// savedContext returns the kubeconfig context the user last picked in the
// switcher for this connection, or "" when none was chosen.
func (p *plugin) savedContext(id string) string {
	out, perr := p.handlePreferences("ui/preferences-get", map[string]any{"connectionId": id}, json.RawMessage(`{}`))
	if perr != nil {
		return ""
	}
	if m, ok := out.(map[string]any); ok {
		if values, ok := m["values"].(map[string]string); ok {
			return values[contextPreferenceKey]
		}
	}
	return ""
}

func (p *plugin) saveContext(id, name string) {
	raw, _ := json.Marshal(map[string]any{"connectionId": id, "key": contextPreferenceKey, "value": name})
	_, _ = p.handlePreferences("ui/preferences-set", map[string]any{"connectionId": id}, raw)
}

const forwardsPreferenceKey = "portForwards"

// autoStartForwards restarts the saved port forwards the user flagged as
// "start automatically". It runs in the background so connecting stays fast;
// the forwards close again with the connection like any other session.
func (p *plugin) autoStartForwards(id string, c *kube.Client) {
	out, perr := p.handlePreferences("ui/preferences-get", map[string]any{"connectionId": id}, json.RawMessage(`{}`))
	if perr != nil {
		return
	}
	m, ok := out.(map[string]any)
	if !ok {
		return
	}
	values, _ := m["values"].(map[string]string)
	items := sessions.ForContext(sessions.ParseAutoForwards(values[forwardsPreferenceKey]), c.ContextName)
	if len(items) == 0 {
		return
	}
	go p.sessions.AutoStart(c.Context, c, id, items)
}
