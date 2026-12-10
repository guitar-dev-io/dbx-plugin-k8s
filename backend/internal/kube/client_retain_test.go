package kube

import (
	"context"
	"testing"
)

// A port forward holds its client: Close tears the client down but its context
// lives until the last holder releases it.
func TestRetainedClientOutlivesCloseUntilReleased(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	c := &Client{Context: ctx, cancel: cancel}
	c.Retain()
	c.Retain()
	c.Close()
	if ctx.Err() != nil {
		t.Fatal("closing a retained client cancelled its context")
	}
	c.Release()
	if ctx.Err() != nil {
		t.Fatal("context cancelled while a holder remained")
	}
	c.Release()
	if ctx.Err() == nil {
		t.Fatal("last release did not cancel the closed client")
	}
}

func TestUnretainedClientIsCancelledByClose(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	c := &Client{Context: ctx, cancel: cancel}
	c.Close()
	if ctx.Err() == nil {
		t.Fatal("close did not cancel an unretained client")
	}
}

func TestReleaseBeforeCloseDoesNotCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	c := &Client{Context: ctx, cancel: cancel}
	c.Retain()
	c.Release()
	if ctx.Err() != nil {
		t.Fatal("release cancelled a client that was never closed")
	}
}
