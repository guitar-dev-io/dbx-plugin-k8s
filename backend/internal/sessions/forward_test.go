package sessions

import (
	"testing"

	core "k8s.io/api/core/v1"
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
