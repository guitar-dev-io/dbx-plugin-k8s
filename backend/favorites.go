package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/eryajf/dbx-plugin-k8s/internal/connection"
	dbx "github.com/t8y2/dbx/plugins/sdk/go/dbx-plugin-sdk"
)

// Save resource identity only. Never persist resource data, labels or annotations.
type favorite struct {
	Resource struct {
		Group      string   `json:"group"`
		Version    string   `json:"version"`
		Resource   string   `json:"resource"`
		Kind       string   `json:"kind"`
		Namespaced bool     `json:"namespaced"`
		Verbs      []string `json:"verbs"`
	} `json:"resource"`
	Object struct {
		APIVersion string `json:"apiVersion"`
		Kind       string `json:"kind"`
		Metadata   struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace,omitempty"`
		} `json:"metadata"`
	} `json:"object"`
	// Context is the kubeconfig context the favorite was saved in. Empty means it
	// was saved before favorites were tracked per context.
	Context string `json:"context,omitempty"`
}

func (f favorite) key() string {
	return strings.Join([]string{f.Resource.Group, f.Resource.Version, f.Resource.Resource, f.Object.Metadata.Namespace, f.Object.Metadata.Name}, "/")
}

// entryKey separates favorites of different contexts that share a resource name.
// Entries without a context keep their original key.
func (f favorite) entryKey() string {
	if f.Context == "" {
		return f.key()
	}
	return f.Context + "\x00" + f.key()
}

type favoriteStore struct {
	mu    sync.Mutex
	path  string
	items map[string]map[string]favorite
}

func (p *plugin) handleFavorites(method string, v map[string]any, raw json.RawMessage) (any, *dbx.PluginError) {
	id := connection.ID(v)
	if strings.TrimSpace(id) == "" {
		return nil, dbx.NewError(-32602, "connectionId is required")
	}
	s := &p.favorites
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.items == nil {
		if s.path == "" {
			dir, err := os.UserConfigDir()
			if err != nil {
				return nil, classify(err)
			}
			s.path = filepath.Join(dir, "dbx-plugin-k8s", "favorites.json")
		}
		items := map[string]map[string]favorite{}
		data, err := os.ReadFile(s.path)
		if err == nil {
			if err = json.Unmarshal(data, &items); err != nil {
				return nil, classify(err)
			}
		} else if !os.IsNotExist(err) {
			return nil, classify(err)
		}
		if items == nil {
			items = map[string]map[string]favorite{}
		}
		s.items = items
	}
	// A connection can switch between kubeconfig contexts, and a favorite names
	// objects of one cluster only. Favorites saved before contexts were tracked
	// belong to the context in use now.
	activeContext := ""
	if c, err := p.connections.Get(id); err == nil && c != nil {
		activeContext = c.ContextName
	}
	entries, stamped := stampFavoriteContext(s.items[id], activeContext)
	commit := func(updated map[string]favorite) *dbx.PluginError {
		// Commit memory only after the atomic disk write succeeds.
		next := make(map[string]map[string]favorite, len(s.items)+1)
		for k, value := range s.items {
			next[k] = value
		}
		next[id] = updated
		data, err := json.Marshal(next)
		if err != nil {
			return classify(err)
		}
		if err = os.MkdirAll(filepath.Dir(s.path), 0700); err != nil {
			return classify(err)
		}
		file, err := os.CreateTemp(filepath.Dir(s.path), "favorites-*.tmp")
		if err != nil {
			return classify(err)
		}
		defer os.Remove(file.Name())
		if _, err = file.Write(data); err == nil {
			err = file.Sync()
		}
		closeErr := file.Close()
		if err == nil {
			err = closeErr
		}
		if err == nil {
			err = os.Rename(file.Name(), s.path)
		}
		if err != nil {
			return classify(err)
		}
		s.items = next
		return nil
	}
	if method == "favorite/update" {
		var req struct {
			Item   favorite `json:"item"`
			Remove bool     `json:"remove"`
		}
		if err := json.Unmarshal(raw, &req); err != nil {
			return nil, dbx.NewError(-32602, "invalid favorite parameters")
		}
		f := req.Item
		if f.Resource.Resource == "" || f.Resource.Version == "" || f.Resource.Kind == "" || f.Object.Metadata.Name == "" {
			return nil, dbx.NewError(-32602, "resource version, kind, resource and name are required")
		}
		if f.Resource.Namespaced != (f.Object.Metadata.Namespace != "") {
			return nil, dbx.NewError(-32602, "favorite namespace does not match resource scope")
		}
		f.Context = activeContext
		updated := make(map[string]favorite, len(entries)+1)
		for k, entry := range entries {
			updated[k] = entry
		}
		if req.Remove {
			delete(updated, f.entryKey())
		} else {
			updated[f.entryKey()] = f
		}
		if e := commit(updated); e != nil {
			return nil, e
		}
		entries = updated
	} else if stamped {
		// Persist the migration; listing still works if the disk write fails.
		_ = commit(entries)
	}
	out := make([]favorite, 0, len(entries))
	for _, f := range entries {
		if f.Context == "" || f.Context == activeContext {
			out = append(out, f)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].key() < out[j].key() })
	return map[string]any{"items": out}, nil
}

// stampFavoriteContext assigns favorites saved without a context to the active
// one and reports whether anything changed. It never modifies its input.
func stampFavoriteContext(entries map[string]favorite, context string) (map[string]favorite, bool) {
	if context == "" {
		return entries, false
	}
	changed := false
	for _, f := range entries {
		if f.Context == "" {
			changed = true
			break
		}
	}
	if !changed {
		return entries, false
	}
	out := make(map[string]favorite, len(entries))
	for _, f := range entries {
		if f.Context == "" {
			f.Context = context
		}
		out[f.entryKey()] = f
	}
	return out, true
}
