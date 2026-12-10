package main

import (
	"encoding/json"
	"github.com/eryajf/dbx-plugin-k8s/internal/kube"
	"os"
	"strings"
	"testing"
)

func TestFavoritePersistenceAndIsolation(t *testing.T) {
	p := testPlugin(t)
	item := `{"resource":{"group":"","version":"v1","resource":"secrets","kind":"Secret","namespaced":true,"verbs":["get","list"]},"object":{"kind":"Secret","metadata":{"name":"web","namespace":"default","annotations":{"token":"must-not-persist"}},"data":{"password":"must-not-persist"}}}`
	update := func(connection string, remove bool) {
		t.Helper()
		body := `{"connectionId":"` + connection + `","item":` + item + `,"remove":` + map[bool]string{true: "true", false: "false"}[remove] + `}`
		if _, err := call(p, "favorite/update", body); err != nil {
			t.Fatal(err)
		}
	}
	count := func(p *plugin, connection string) int {
		t.Helper()
		out, err := call(p, "favorite/list", `{"connectionId":"`+connection+`"}`)
		if err != nil {
			t.Fatal(err)
		}
		return len(out.(map[string]any)["items"].([]favorite))
	}
	update("a", false)
	update("a", false)
	if count(p, "a") != 1 || count(p, "b") != 0 {
		t.Fatal("deduplication or connection isolation failed")
	}
	update("b", false)
	update("a", true)
	if count(p, "a") != 0 || count(p, "b") != 1 {
		t.Fatal("deletion crossed connection boundary")
	}
	restarted := testPlugin(t)
	restarted.favorites.path = p.favorites.path
	if count(restarted, "b") != 1 {
		t.Fatal("favorite not restored after restart")
	}
	data, err := os.ReadFile(p.favorites.path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "must-not-persist") {
		t.Fatal("resource secret data persisted")
	}
	var parsed map[string]any
	if err = json.Unmarshal(data, &parsed); err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{`{}`, `{"connectionId":"a"}`, `{"connectionId":"a","item":{"resource":"pods"}}`} {
		if _, err := call(p, "favorite/update", body); err == nil || err.Code != -32602 {
			t.Fatalf("accepted invalid favorite %s: %v", body, err)
		}
	}
}

func TestFavoritesAreScopedToTheActiveContext(t *testing.T) {
	p := testPlugin(t)
	item := `{"resource":{"group":"","version":"v1","resource":"pods","kind":"Pod","namespaced":true},"object":{"kind":"Pod","metadata":{"name":"mongo-1","namespace":"default"}}}`
	list := func() []favorite {
		t.Helper()
		out, err := call(p, "favorite/list", `{"connectionId":"a"}`)
		if err != nil {
			t.Fatal(err)
		}
		return out.(map[string]any)["items"].([]favorite)
	}
	use := func(context string) {
		p.connections.Put("a", &kube.Client{ContextName: context})
	}
	use("ctx-1")
	if _, err := call(p, "favorite/update", `{"connectionId":"a","item":`+item+`}`); err != nil {
		t.Fatal(err)
	}
	if got := list(); len(got) != 1 || got[0].Context != "ctx-1" {
		t.Fatalf("ctx-1 favorites: %+v", got)
	}
	use("ctx-2")
	if got := list(); len(got) != 0 {
		t.Fatalf("favorite of another cluster is listed: %+v", got)
	}
	// The same name in the second cluster is a separate favorite.
	if _, err := call(p, "favorite/update", `{"connectionId":"a","item":`+item+`}`); err != nil {
		t.Fatal(err)
	}
	if got := list(); len(got) != 1 || got[0].Context != "ctx-2" {
		t.Fatalf("ctx-2 favorites: %+v", got)
	}
	if _, err := call(p, "favorite/update", `{"connectionId":"a","item":`+item+`,"remove":true}`); err != nil {
		t.Fatal(err)
	}
	use("ctx-1")
	if got := list(); len(got) != 1 {
		t.Fatalf("removing in ctx-2 removed the ctx-1 favorite: %+v", got)
	}
}

func TestFavoritesSavedWithoutContextBelongToTheActiveOne(t *testing.T) {
	entries := map[string]favorite{}
	old := favorite{}
	old.Resource.Version, old.Resource.Resource, old.Object.Metadata.Name = "v1", "pods", "web"
	entries[old.entryKey()] = old
	got, changed := stampFavoriteContext(entries, "ctx-1")
	if !changed || len(got) != 1 {
		t.Fatalf("not migrated: %+v", got)
	}
	for _, f := range got {
		if f.Context != "ctx-1" {
			t.Fatalf("context not stamped: %+v", f)
		}
	}
	if entries[old.entryKey()].Context != "" {
		t.Fatal("input was modified")
	}
	if _, changed := stampFavoriteContext(entries, ""); changed {
		t.Fatal("stamped without a known context")
	}
}
