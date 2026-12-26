package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

const testOwner = "0123456789abcdef0123456789abcdef"

func mustWriteState(t *testing.T, dir, pairCode, owner string) string {
	t.Helper()
	raw, _ := json.Marshal(map[string]any{
		"v":        6,
		"pairCode": pairCode,
		"owner":    owner,
		"keys":     []any{},
	})
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	path := StatePath(dir)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}
	return path
}

func envFunc(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func decodeErrorJSON(t *testing.T, raw []byte) (bool, string) {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(raw), &m); err != nil {
		t.Fatalf("stderr is not JSON: %q (%v)", string(raw), err)
	}
	okVal, hasOK := m["ok"]
	if !hasOK {
		t.Fatalf("error JSON missing ok: %s", raw)
	}
	ok, _ := okVal.(bool)
	msg, _ := m["error"].(string)
	if msg == "" {
		t.Fatalf("error JSON missing error text: %s", raw)
	}
	return ok, msg
}

func TestResolveLoopbackPort(t *testing.T) {
	cases := []struct {
		name string
		val  string
		want int
	}{
		{"unset", "", 41339},
		{"zero", "0", 41339},
		{"base", "41337", 41339},
		{"shifted", "50000", 50002},
		{"trimmed", " 50000 ", 50002},
		{"negative", "-5", 41339},
		{"non-numeric", "abc", 41339},
		{"overflow", "65534", 41339},
		{"smallest shifted", "1", 3},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ResolveLoopbackPort(envFunc(map[string]string{EnvPortBase: tc.val}))
			if got != tc.want {
				t.Fatalf("port = %d, want %d", got, tc.want)
			}
		})
	}
	if got := ResolveLoopbackPort(nil); got != DefaultLoopbackPort {
		t.Fatalf("nil getenv port = %d", got)
	}
}

func TestResolveDataDir(t *testing.T) {
	cwdOK := func() (string, error) { return `C:\work\dir`, nil }
	cwdFail := func() (string, error) { return "", errors.New("no cwd") }

	if got := ResolveDataDir(envFunc(map[string]string{EnvDataDir: `C:\custom\data`, "LOCALAPPDATA": `C:\Local`}), cwdOK); got != `C:\custom\data` {
		t.Fatalf("explicit data dir = %q", got)
	}
	wantLocal := filepath.Join(`C:\Local`, "OCPhoneLink")
	if got := ResolveDataDir(envFunc(map[string]string{"LOCALAPPDATA": `C:\Local`}), cwdOK); got != wantLocal {
		t.Fatalf("localappdata dir = %q, want %q", got, wantLocal)
	}
	wantCWD := filepath.Join(`C:\work\dir`, "OCPhoneLink")
	if got := ResolveDataDir(envFunc(nil), cwdOK); got != wantCWD {
		t.Fatalf("cwd fallback = %q, want %q", got, wantCWD)
	}
	if got := ResolveDataDir(envFunc(nil), cwdFail); got != filepath.Join(".", "OCPhoneLink") {
		t.Fatalf("failed cwd fallback = %q", got)
	}
	if got := StatePath(`C:\data`); got != filepath.Join(`C:\data`, "state.json") {
		t.Fatalf("state path = %q", got)
	}
}

func TestLoadStateValid(t *testing.T) {
	dir := t.TempDir()
	path := mustWriteState(t, dir, "123456", testOwner)
	st, err := LoadState(path)
	if err != nil {
		t.Fatalf("LoadState: %v", err)
	}
	if st.PairCode != "123456" || st.Owner != testOwner {
		t.Fatalf("state = %+v", st)
	}
}

func TestLoadStateErrors(t *testing.T) {
	owner := testOwner
	cases := []struct {
		name    string
		raw     string
		wantSub string
	}{
		{"invalid json", "{", "not valid JSON"},
		{"wrong version", `{"v":5,"pairCode":"123456","owner":"` + owner + `"}`, "version 6"},
		{"missing version", `{"pairCode":"123456","owner":"` + owner + `"}`, "version 6"},
		{"missing pair code", `{"v":6,"owner":"` + owner + `"}`, "pairCode"},
		{"short pair code", `{"v":6,"pairCode":"12345","owner":"` + owner + `"}`, "pairCode"},
		{"non-digit pair code", `{"v":6,"pairCode":"12a456","owner":"` + owner + `"}`, "pairCode"},
		{"missing owner", `{"v":6,"pairCode":"123456"}`, "owner"},
		{"short owner", `{"v":6,"pairCode":"123456","owner":"abc"}`, "owner"},
		{"non-hex owner", `{"v":6,"pairCode":"123456","owner":"ssssssssssssssssssssssssssssssss"}`, "owner"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			if err := os.WriteFile(path, []byte(tc.raw), 0o600); err != nil {
				t.Fatal(err)
			}
			_, err := LoadState(path)
			if err == nil {
				t.Fatal("expected error")
			}
			var se *StateError
			if !errors.As(err, &se) {
				t.Fatalf("error type = %T, want *StateError", err)
			}
			if !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("error = %q, want substring %q", err, tc.wantSub)
			}
			if strings.Contains(err.Error(), owner) || strings.Contains(err.Error(), "ssssssssssssssssssssssssssssssss") {
				t.Fatalf("error leaks owner: %q", err)
			}
		})
	}
	t.Run("missing file", func(t *testing.T) {
		_, err := LoadState(filepath.Join(t.TempDir(), "nope.json"))
		if err == nil || !strings.Contains(err.Error(), "state unavailable") {
			t.Fatalf("err = %v", err)
		}
	})
}

func TestClientStatusAndExactCookie(t *testing.T) {
	rawStatus := `{"ok":true,"version":"2.7.0","pairCode":"123456","upstream":true,"pairingEnabled":false,"url":"https://192.168.1.20:41340","urls":["https://192.168.1.20:41340"],"httpsPort":41338,"proxyPort":41340,"devices":[{"id":"0123456789abcdef","name":"Pixel 8","device":"android","issued":1700000000000,"lastUsed":1700000060000,"lastIp":"192.168.1.5","key":"opaque-1"},{"id":null,"name":null,"device":"tablet","issued":"1700000100000","lastUsed":null,"lastIp":null,"index":2}],"extra":1}` + "\n"
	var gotCookie string
	var cookieValues []string
	var gotMethod, gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotCookie = r.Header.Get("Cookie")
		cookieValues = append([]string(nil), r.Header.Values("Cookie")...)
		gotMethod, gotPath = r.Method, r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, rawStatus)
	}))
	defer srv.Close()

	c := NewClient(srv.URL)
	c.Timeout = 500 * time.Millisecond
	res, err := c.Status(testOwner)
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if gotMethod != http.MethodGet || gotPath != "/status" {
		t.Fatalf("request = %s %s", gotMethod, gotPath)
	}
	if gotCookie != "ocpl_owner="+testOwner || len(cookieValues) != 1 || cookieValues[0] != "ocpl_owner="+testOwner {
		t.Fatalf("cookie header = %q values=%q", gotCookie, cookieValues)
	}
	if string(res.Raw) != rawStatus {
		t.Fatalf("raw status changed: %q", res.Raw)
	}
	st := res.Status
	if st.Version != "2.7.0" || st.PairCode != "123456" || !st.UpstreamOnline() || st.PairingOn() {
		t.Fatalf("status header fields wrong: %+v", st)
	}
	if st.LANURL != "https://192.168.1.20:41338" {
		t.Fatalf("LANURL = %q", st.LANURL)
	}
	if len(st.Devices) != 2 {
		t.Fatalf("devices = %d", len(st.Devices))
	}
	d0, d1 := st.Devices[0], st.Devices[1]
	if d0.ID != "0123456789abcdef" || d0.Key != "opaque-1" || d0.Name != "Pixel 8" || d0.Device != "android" || d0.Issued != 1700000000000 || d0.LastUsed != 1700000060000 || d0.LastIP != "192.168.1.5" {
		t.Fatalf("device 0 = %+v", d0)
	}
	if field, value, ok := d0.RevokeValue(); !ok || field != "id" || value != "0123456789abcdef" {
		t.Fatalf("device 0 revoke = %q %#v %v", field, value, ok)
	}
	if d1.Name != "" || d1.Device != "tablet" || d1.Issued != 1700000100000 || d1.LastUsed != 0 || !d1.HasIndex || d1.Index != 2 {
		t.Fatalf("device 1 = %+v", d1)
	}
	if field, value, ok := d1.RevokeValue(); !ok || field != "key" || value != 2 {
		t.Fatalf("index revoke value = %q %#v, %v", field, value, ok)
	}
}

func TestClientChunkedAndCloseDelimitedResponses(t *testing.T) {
	raw := `{"ok":true,"pairCode":"123456","upstream":true,"pairingEnabled":false,"url":"https://192.168.1.20:41340","urls":["https://192.168.1.20:41340"],"httpsPort":41338,"proxyPort":41340,"devices":[{"id":"0123456789abcdef","name":"Pixel","lastUsed":1760000000000}]}`

	t.Run("chunked transfer encoding", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			flusher, _ := w.(http.Flusher)
			_, _ = io.WriteString(w, raw[:23])
			if flusher != nil {
				flusher.Flush()
			}
			_, _ = io.WriteString(w, raw[23:67])
			if flusher != nil {
				flusher.Flush()
			}
			_, _ = io.WriteString(w, raw[67:])
		}))
		defer srv.Close()
		c := NewClient(srv.URL)
		c.Timeout = time.Second
		res, err := c.Status(testOwner)
		if err != nil {
			t.Fatalf("Status over chunked response: %v", err)
		}
		if string(res.Raw) != raw {
			t.Fatalf("raw chunked body = %q", res.Raw)
		}
		if res.Status.PairingOn() || res.Status.LANURL != "https://192.168.1.20:41338" || len(res.Status.Devices) != 1 {
			t.Fatalf("chunked status = %+v", res.Status)
		}
	})

	t.Run("close delimited body", func(t *testing.T) {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer ln.Close()
		served := make(chan error, 1)
		go func() {
			conn, err := ln.Accept()
			if err != nil {
				served <- err
				return
			}
			defer conn.Close()
			br := bufio.NewReader(conn)
			for {
				line, err := br.ReadString('\n')
				if err != nil {
					served <- err
					return
				}
				if line == "\r\n" {
					break
				}
			}
			_, err = fmt.Fprintf(conn, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n%s", raw)
			served <- err
		}()
		c := NewClient("http://" + ln.Addr().String())
		c.Timeout = time.Second
		res, err := c.Status(testOwner)
		if err != nil {
			t.Fatalf("Status over close-delimited response: %v", err)
		}
		if string(res.Raw) != raw {
			t.Fatalf("raw close body = %q", res.Raw)
		}
		if serveErr := <-served; serveErr != nil {
			t.Fatalf("mock server: %v", serveErr)
		}
	})
}

func TestParseStatusOptionalFields(t *testing.T) {
	t.Run("minimal", func(t *testing.T) {
		st, err := parseStatus([]byte(`{"ok":true,"pairCode":"123456"}`))
		if err != nil {
			t.Fatal(err)
		}
		if st.Devices == nil || len(st.Devices) != 0 {
			t.Fatalf("devices should be empty non-nil: %#v", st.Devices)
		}
		if !st.PairingOn() {
			t.Fatal("missing pairingEnabled should default on")
		}
		if st.UpstreamOnline() || st.LANURL != "" {
			t.Fatalf("unexpected optional fields: %+v", st)
		}
	})
	upstreamCases := []struct {
		raw  string
		want bool
	}{
		{`true`, true},
		{`false`, false},
		{`null`, false},
		{`""`, false},
		{`"up"`, true},
		{`"offline"`, false},
		{`{"online":true}`, true},
		{`{"online":false}`, false},
		{`{"state":"connected"}`, true},
		{`{"state":"down"}`, false},
		{`42`, false},
	}
	for _, tc := range upstreamCases {
		if got := upstreamOnline([]byte(tc.raw)); got != tc.want {
			t.Errorf("upstreamOnline(%s) = %v, want %v", tc.raw, got, tc.want)
		}
	}
	lanCases := []struct {
		name string
		raw  string
		want string
	}{
		{"status proxy urls with httpsPort", `{"url":"https://192.168.1.20:41340","urls":["https://192.168.1.20:41340"],"httpsPort":41338,"proxyPort":41340}`, "https://192.168.1.20:41338"},
		{"string httpsPort", `{"url":"https://192.168.1.20:41340","httpsPort":"41338"}`, "https://192.168.1.20:41338"},
		{"lan field", `{"lan":"192.168.1.25:41340","httpsPort":41338}`, "https://192.168.1.25:41338"},
		{"lan object host", `{"lan":{"host":"10.0.0.7"},"httpsPort":41338}`, "https://10.0.0.7:41338"},
		{"skip loopback url", `{"url":"https://127.0.0.1:41340","urls":["https://127.0.0.1:41340","https://10.0.0.8:41340"],"httpsPort":41338,"proxyPort":41340}`, "https://10.0.0.8:41338"},
		{"loopback only url", `{"url":"https://127.0.0.1:41340","urls":["https://127.0.0.1:41340"],"httpsPort":41338,"proxyPort":41340}`, ""},
		{"localhost only", `{"url":"https://localhost:41340","httpsPort":41338}`, ""},
		{"missing httpsPort", `{"url":"https://192.168.1.20:41340","proxyPort":41340}`, ""},
		{"zero httpsPort", `{"url":"https://192.168.1.20:41340","httpsPort":0}`, ""},
		{"out of range httpsPort", `{"url":"https://192.168.1.20:41340","httpsPort":70000}`, ""},
		{"bad httpsPort", `{"url":"https://192.168.1.20:41340","httpsPort":"abc"}`, ""},
		{"null httpsPort", `{"url":"https://192.168.1.20:41340","httpsPort":null}`, ""},
		{"absent host", `{"httpsPort":41338}`, ""},
		{"null lanUrl", `{"lanUrl":null,"httpsPort":41338}`, ""},
		{"legacy lanUrl with httpsPort", `{"lanUrl":"http://192.168.1.20:41340","httpsPort":41338}`, "https://192.168.1.20:41338"},
		{"ipv6 lan host", `{"url":"https://[fe80::1]:41340","httpsPort":41338}`, "https://[fe80::1]:41338"},
	}
	for _, tc := range lanCases {
		t.Run(tc.name, func(t *testing.T) {
			got := extractLAN([]byte(tc.raw))
			if got != tc.want {
				t.Fatalf("extractLAN = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestClientStatusErrors(t *testing.T) {
	cases := []struct {
		name    string
		code    int
		body    string
		wantSub string
	}{
		{"403 json", 403, `{"ok":false,"error":"owner-only"}`, "403: owner-only"},
		{"500 json", 500, `{"ok":false,"error":"save-failed"}`, "500: save-failed"},
		{"500 text", 500, `boom`, "500"},
		{"404 text", 404, `Nothing here. The panel is elsewhere.`, "404"},
		{"200 ok false", 200, `{"ok":false,"error":"nope"}`, "nope"},
		{"200 invalid json", 200, `not-json`, "invalid status JSON"},
		{"200 short code", 200, `{"ok":true,"pairCode":"12345"}`, "pairCode"},
		{"200 missing code", 200, `{"ok":true}`, "pairCode"},
		{"200 bad device", 200, `{"ok":true,"pairCode":"123456","devices":[{"name":{}}]}`, "invalid status JSON"},
		{"200 devices wrong type", 200, `{"ok":true,"pairCode":"123456","devices":"nope"}`, "invalid status JSON"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.code)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			c := NewClient(srv.URL)
			c.Timeout = 500 * time.Millisecond
			_, err := c.Status(testOwner)
			if err == nil {
				t.Fatal("expected error")
			}
			if errors.Is(err, ErrUnreachable) {
				t.Fatalf("HTTP error marked unreachable: %v", err)
			}
			if !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("error = %q, want substring %q", err, tc.wantSub)
			}
			if strings.Contains(err.Error(), testOwner) {
				t.Fatalf("error leaks owner: %v", err)
			}
		})
	}
}

func TestClientRotate(t *testing.T) {
	var gotMethod, gotPath, gotCookie, gotType, gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod, gotPath = r.Method, r.URL.Path
		gotCookie = r.Header.Get("Cookie")
		gotType = r.Header.Get("Content-Type")
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		_, _ = io.WriteString(w, `{"ok":true,"pairCode":"654321"}`)
	}))
	defer srv.Close()
	c := NewClient(srv.URL)
	c.Timeout = 500 * time.Millisecond
	resp, err := c.Rotate(testOwner)
	if err != nil {
		t.Fatalf("Rotate: %v", err)
	}
	if resp.PairCode != "654321" || !resp.Ok {
		t.Fatalf("resp = %+v", resp)
	}
	if gotMethod != http.MethodPost || gotPath != "/rotate" {
		t.Fatalf("request = %s %s", gotMethod, gotPath)
	}
	if gotCookie != "ocpl_owner="+testOwner {
		t.Fatalf("cookie = %q", gotCookie)
	}
	if !strings.HasPrefix(gotType, "application/json") || gotBody != "{}" {
		t.Fatalf("content-type=%q body=%q", gotType, gotBody)
	}

	errCases := []struct {
		name, body string
		code       int
		wantSub    string
	}{
		{"500", `{"ok":false,"error":"save-failed"}`, 500, "500: save-failed"},
		{"200 ok false", `{"ok":false,"error":"paused"}`, 200, "paused"},
		{"short code", `{"ok":true,"pairCode":"12"}`, 200, "missing pairCode"},
		{"invalid json", `oops`, 200, "invalid rotate response"},
		{"404", `nothing`, 404, "404"},
	}
	for _, tc := range errCases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.code)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			_, err := NewClient(srv.URL).Rotate(testOwner)
			if err == nil || errors.Is(err, ErrUnreachable) || !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("err = %v, want substring %q", err, tc.wantSub)
			}
		})
	}
}

func TestClientRevoke(t *testing.T) {
	const fullHash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	cases := []struct {
		name     string
		field    string
		value    any
		wantBody string
	}{
		{"device id", "id", "deadbeef01234567", `{"id":"deadbeef01234567"}`},
		{"device id trimmed", "id", "  deadbeef01234567  ", `{"id":"deadbeef01234567"}`},
		{"legacy full hash key", "key", fullHash, `{"key":"` + fullHash + `"}`},
		{"legacy h key", "key", "deadbeef", `{"key":"deadbeef"}`},
		{"index key", "key", 3, `{"key":3}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotMethod, gotPath, gotCookie, gotType, gotBody string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotMethod, gotPath = r.Method, r.URL.Path
				gotCookie = r.Header.Get("Cookie")
				gotType = r.Header.Get("Content-Type")
				b, _ := io.ReadAll(r.Body)
				gotBody = string(b)
				_, _ = io.WriteString(w, `{"ok":true,"revoked":1,"keys":0}`)
			}))
			defer srv.Close()
			resp, err := NewClient(srv.URL).Revoke(testOwner, tc.field, tc.value)
			if err != nil {
				t.Fatalf("Revoke: %v", err)
			}
			if !resp.Ok {
				t.Fatalf("resp = %+v", resp)
			}
			if gotMethod != http.MethodPost || gotPath != "/revoke" {
				t.Fatalf("request = %s %s", gotMethod, gotPath)
			}
			if gotCookie != "ocpl_owner="+testOwner || !strings.HasPrefix(gotType, "application/json") {
				t.Fatalf("cookie=%q content-type=%q", gotCookie, gotType)
			}
			if gotBody != tc.wantBody {
				t.Fatalf("body = %q, want %q", gotBody, tc.wantBody)
			}
		})
	}
	t.Run("revoke all sends empty object", func(t *testing.T) {
		var gotMethod, gotPath, gotCookie, gotBody string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotMethod, gotPath = r.Method, r.URL.Path
			gotCookie = r.Header.Get("Cookie")
			b, _ := io.ReadAll(r.Body)
			gotBody = string(b)
			_, _ = io.WriteString(w, `{"ok":true,"revoked":2,"keys":0}`)
		}))
		defer srv.Close()
		resp, err := NewClient(srv.URL).RevokeAll(testOwner)
		if err != nil || !resp.Ok {
			t.Fatalf("RevokeAll resp=%+v err=%v", resp, err)
		}
		if gotMethod != http.MethodPost || gotPath != "/revoke" || gotCookie != "ocpl_owner="+testOwner {
			t.Fatalf("request = %s %s cookie=%q", gotMethod, gotPath, gotCookie)
		}
		if gotBody != `{}` {
			t.Fatalf("body = %q, want {}", gotBody)
		}
	})
	invalidCases := []struct {
		name  string
		field string
		value any
	}{
		{"empty field", "", "value"},
		{"empty id", "id", "  "},
		{"non-string id", "id", 5},
		{"empty key", "key", ""},
		{"nil key", "key", nil},
		{"unknown field", "name", "value"},
	}
	for _, tc := range invalidCases {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			_, err := NewClient("http://127.0.0.1:1").Revoke(testOwner, tc.field, tc.value)
			if err == nil {
				t.Fatal("expected local payload error")
			}
			if strings.Contains(err.Error(), testOwner) {
				t.Fatalf("error leaks owner: %v", err)
			}
		})
	}
	errCases := []struct {
		name, body string
		code       int
		wantSub    string
	}{
		{"403", `{"ok":false,"error":"owner-only"}`, 403, "403: owner-only"},
		{"200 ok false", `{"ok":false,"error":"revoke-failed"}`, 200, "revoke-failed"},
		{"invalid json", `nope`, 200, "invalid revoke response"},
	}
	for _, tc := range errCases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.code)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			_, err := NewClient(srv.URL).Revoke(testOwner, "key", "k")
			if err == nil || errors.Is(err, ErrUnreachable) || !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("err = %v, want substring %q", err, tc.wantSub)
			}
		})
	}
}

func TestClientSetPairing(t *testing.T) {
	cases := []struct {
		name         string
		enabled      bool
		wantBody     string
		response     string
		wantEnabled  bool
		wantFallback bool
	}{
		{"pause pairingEnabled field", false, `{"enabled":false}`, `{"ok":true,"pairingEnabled":false}`, false, true},
		{"resume enabled field", true, `{"enabled":true}`, `{"ok":true,"enabled":true}`, true, false},
		{"bare ok uses fallback", false, `{"enabled":false}`, `{"ok":true}`, false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotMethod, gotPath, gotCookie, gotType, gotBody string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotMethod, gotPath = r.Method, r.URL.Path
				gotCookie = r.Header.Get("Cookie")
				gotType = r.Header.Get("Content-Type")
				b, _ := io.ReadAll(r.Body)
				gotBody = string(b)
				_, _ = io.WriteString(w, tc.response)
			}))
			defer srv.Close()
			resp, err := NewClient(srv.URL).SetPairing(testOwner, tc.enabled)
			if err != nil {
				t.Fatalf("SetPairing: %v", err)
			}
			if gotMethod != http.MethodPost || gotPath != "/pairing" || gotCookie != "ocpl_owner="+testOwner || !strings.HasPrefix(gotType, "application/json") {
				t.Fatalf("request = %s %s cookie=%q type=%q", gotMethod, gotPath, gotCookie, gotType)
			}
			if gotBody != tc.wantBody {
				t.Fatalf("body = %q, want %q", gotBody, tc.wantBody)
			}
			if got := resp.EnabledValue(tc.wantFallback); got != tc.wantEnabled {
				t.Fatalf("enabled = %v, want %v", got, tc.wantEnabled)
			}
		})
	}
	errCases := []struct {
		name, body string
		code       int
		wantSub    string
	}{
		{"404 unsupported", `Nothing here`, 404, "404"},
		{"200 ok false", `{"ok":false,"error":"pairing-locked"}`, 200, "pairing-locked"},
		{"invalid json", `nope`, 200, "invalid pairing response"},
	}
	for _, tc := range errCases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.code)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			_, err := NewClient(srv.URL).SetPairing(testOwner, false)
			if err == nil || errors.Is(err, ErrUnreachable) || !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("err = %v, want substring %q", err, tc.wantSub)
			}
		})
	}
}

func TestClientUnreachableAndTimeout(t *testing.T) {
	t.Run("default timeout", func(t *testing.T) {
		c := NewClient("http://127.0.0.1:1")
		if c.Timeout != DefaultRequestTimeout || c.Timeout <= 0 || c.Timeout > 3*time.Second {
			t.Fatalf("default timeout = %v", c.Timeout)
		}
	})
	t.Run("connection refused", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
		target := srv.URL
		srv.Close()
		c := NewClient(target)
		c.Timeout = 400 * time.Millisecond
		start := time.Now()
		_, err := c.Status(testOwner)
		if err == nil || !errors.Is(err, ErrUnreachable) {
			t.Fatalf("err = %v, want ErrUnreachable", err)
		}
		if elapsed := time.Since(start); elapsed > 3*time.Second {
			t.Fatalf("unreachable took too long: %v", elapsed)
		}
	})
	t.Run("timeout", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
			case <-time.After(2 * time.Second):
			}
		}))
		defer srv.Close()
		c := NewClient(srv.URL)
		c.Timeout = 60 * time.Millisecond
		start := time.Now()
		_, err := c.Status(testOwner)
		elapsed := time.Since(start)
		if err == nil || !errors.Is(err, ErrUnreachable) {
			t.Fatalf("err = %v, want ErrUnreachable", err)
		}
		if elapsed > time.Second {
			t.Fatalf("timeout took too long: %v", elapsed)
		}
		if elapsed < 30*time.Millisecond {
			t.Fatalf("timeout returned too early: %v", elapsed)
		}
	})
}

func TestRunCheckSuccessRawStdoutAndCookie(t *testing.T) {
	raw := `{"ok":true,"version":"2.7.0","pairCode":"123456","upstream":true,"devices":[]}`
	var gotCookie, gotPath, gotMethod string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotCookie, gotPath, gotMethod = r.Header.Get("Cookie"), r.URL.Path, r.Method
		_, _ = io.WriteString(w, raw)
	}))
	defer srv.Close()

	dir := t.TempDir()
	statePath := mustWriteState(t, dir, "123456", testOwner)
	c := NewClient(srv.URL)
	c.Timeout = 500 * time.Millisecond
	var stdout, stderr bytes.Buffer
	code := runCheck(statePath, c, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("runCheck code = %d, stderr=%q", code, stderr.String())
	}
	if stdout.String() != raw+"\n" {
		t.Fatalf("stdout = %q, want raw status plus newline", stdout.String())
	}
	if stderr.Len() != 0 {
		t.Fatalf("stderr = %q", stderr.String())
	}
	if gotMethod != http.MethodGet || gotPath != "/status" || gotCookie != "ocpl_owner="+testOwner {
		t.Fatalf("request = %s %s cookie=%q", gotMethod, gotPath, gotCookie)
	}
}

func TestRunCheckPreservesTrailingNewline(t *testing.T) {
	raw := "{\"ok\":true,\"pairCode\":\"123456\"}\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, raw)
	}))
	defer srv.Close()
	statePath := mustWriteState(t, t.TempDir(), "123456", testOwner)
	var stdout, stderr bytes.Buffer
	if code := runCheck(statePath, NewClient(srv.URL), &stdout, &stderr); code != 0 {
		t.Fatalf("code = %d stderr=%q", code, stderr.String())
	}
	if stdout.String() != raw {
		t.Fatalf("stdout = %q, want exact raw status", stdout.String())
	}
}

func TestRunCheckErrorsJSONNoOwnerLeak(t *testing.T) {
	t.Run("missing state", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		code := runCheck(filepath.Join(t.TempDir(), "state.json"), NewClient("http://127.0.0.1:1"), &stdout, &stderr)
		if code != 1 || stdout.Len() != 0 {
			t.Fatalf("code=%d stdout=%q stderr=%q", code, stdout.String(), stderr.String())
		}
		ok, msg := decodeErrorJSON(t, stderr.Bytes())
		if ok || !strings.Contains(msg, "state unavailable") {
			t.Fatalf("error JSON = ok:%v msg:%q", ok, msg)
		}
	})
	t.Run("server error", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `{"ok":false,"error":"owner-only"}`)
		}))
		defer srv.Close()
		statePath := mustWriteState(t, t.TempDir(), "123456", testOwner)
		var stdout, stderr bytes.Buffer
		code := runCheck(statePath, NewClient(srv.URL), &stdout, &stderr)
		if code != 1 || stdout.Len() != 0 {
			t.Fatalf("code=%d stdout=%q", code, stdout.String())
		}
		ok, msg := decodeErrorJSON(t, stderr.Bytes())
		if ok || !strings.Contains(msg, "owner-only") || strings.Contains(msg, testOwner) {
			t.Fatalf("error JSON = ok:%v msg:%q", ok, msg)
		}
	})
	t.Run("invalid owner not echoed", func(t *testing.T) {
		badOwner := strings.Repeat("z", 32)
		statePath := filepath.Join(t.TempDir(), "state.json")
		raw := `{"v":6,"pairCode":"123456","owner":"` + badOwner + `"}`
		if err := os.WriteFile(statePath, []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		var stdout, stderr bytes.Buffer
		code := runCheck(statePath, NewClient("http://127.0.0.1:1"), &stdout, &stderr)
		if code != 1 {
			t.Fatalf("code = %d", code)
		}
		if strings.Contains(stderr.String(), badOwner) || strings.Contains(stdout.String(), badOwner) {
			t.Fatalf("owner leaked: stdout=%q stderr=%q", stdout.String(), stderr.String())
		}
		ok, msg := decodeErrorJSON(t, stderr.Bytes())
		if ok || !strings.Contains(msg, "owner") {
			t.Fatalf("error JSON = ok:%v msg:%q", ok, msg)
		}
	})
}

func TestRunCheckIntegrationAndBadArgs(t *testing.T) {
	raw := `{"ok":true,"pairCode":"123456","upstream":true,"devices":[]}`
	var gotCookie string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotCookie = r.Header.Get("Cookie")
		_, _ = io.WriteString(w, raw)
	}))
	defer srv.Close()
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	port := u.Port()
	portNum := 0
	for _, ch := range port {
		portNum = portNum*10 + int(ch-'0')
	}
	if portNum <= 3 {
		t.Fatalf("unexpected test server port %q", port)
	}
	dir := t.TempDir()
	mustWriteState(t, dir, "123456", testOwner)
	env := envFunc(map[string]string{
		EnvPortBase: fmt.Sprintf("%d", portNum-2),
		EnvDataDir:  dir,
	})
	var stdout, stderr bytes.Buffer
	code := run([]string{"--check"}, &stdout, &stderr, env, nil)
	if code != 0 {
		t.Fatalf("run --check code=%d stderr=%q stdout=%q", code, stderr.String(), stdout.String())
	}
	if gotCookie != "ocpl_owner="+testOwner {
		t.Fatalf("cookie = %q", gotCookie)
	}
	if strings.TrimSpace(stdout.String()) != raw {
		t.Fatalf("stdout = %q", stdout.String())
	}
	if stderr.Len() != 0 {
		t.Fatalf("stderr = %q", stderr.String())
	}

	t.Run("unknown argument", func(t *testing.T) {
		var out, errBuf bytes.Buffer
		called := false
		getenv := func(string) string { called = true; return "" }
		code := run([]string{"--bogus"}, &out, &errBuf, getenv, nil)
		if code != 2 || out.Len() != 0 || called {
			t.Fatalf("code=%d called=%v out=%q err=%q", code, called, out.String(), errBuf.String())
		}
		ok, msg := decodeErrorJSON(t, errBuf.Bytes())
		if ok || !strings.Contains(msg, "--bogus") {
			t.Fatalf("error JSON = ok:%v msg:%q", ok, msg)
		}
	})
}

func TestRunCheckUnreachableFailsFast(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	if port <= 3 {
		t.Fatalf("unexpected closed listener port %d", port)
	}
	dir := t.TempDir()
	mustWriteState(t, dir, "123456", testOwner)
	env := envFunc(map[string]string{
		EnvPortBase: fmt.Sprintf("%d", port-2),
		EnvDataDir:  dir,
	})
	var stdout, stderr bytes.Buffer
	start := time.Now()
	code := run([]string{"--check"}, &stdout, &stderr, env, nil)
	elapsed := time.Since(start)
	if code != 1 || stdout.Len() != 0 {
		t.Fatalf("code=%d stdout=%q stderr=%q", code, stdout.String(), stderr.String())
	}
	if elapsed > 3*time.Second {
		t.Fatalf("--check unreachable took %v", elapsed)
	}
	ok, msg := decodeErrorJSON(t, stderr.Bytes())
	if ok || !strings.Contains(msg, "unreachable") {
		t.Fatalf("error JSON = ok:%v msg:%q", ok, msg)
	}
}

func TestUIStatusTransitions(t *testing.T) {
	u := newUIState()
	if u.connection() != connStarting || connectionLabel(u.connection()) != "Starting" {
		t.Fatalf("initial connection = %v label=%q", u.connection(), connectionLabel(u.connection()))
	}
	if !u.PairingEnabled || !u.NotifyNewDevices {
		t.Fatalf("defaults = %+v", u)
	} else {
		// keep the defaults assertion readable
	}
	off := false
	status := &Status{
		Ok:             true,
		Version:        "3.0.0",
		PairCode:       "123456",
		Devices:        []Device{{Name: "Pixel", Key: "k1"}},
		Upstream:       json.RawMessage(`true`),
		PairingEnabled: &off,
	}
	u.applyStatus(status)
	if u.connection() != connLive || connectionLabel(u.connection()) != "Live" {
		t.Fatalf("live connection = %v", u.connection())
	}
	if !u.Online || !u.HasStatus || !u.Upstream || u.PairCode != "123456" || u.Version != "3.0.0" {
		t.Fatalf("after live status = %+v", u)
	}
	if u.PairingEnabled || len(u.Devices) != 1 {
		t.Fatalf("optional status fields = %+v", u)
	}
	status.Devices[0].Name = "Mutated"
	if u.Devices[0].Name != "Pixel" {
		t.Fatalf("devices slice aliases status: %+v", u.Devices)
	}

	// A nil pairingEnabled field must preserve the last known toggle.
	u.applyStatus(&Status{Ok: true, PairCode: "654321", Upstream: json.RawMessage(`true`)})
	if u.PairingEnabled || u.PairCode != "654321" {
		t.Fatalf("nil pairingEnabled should retain false: %+v", u)
	}
	on := true
	u.applyStatus(&Status{Ok: true, PairCode: "654321", Upstream: json.RawMessage(`true`), PairingEnabled: &on})
	if !u.PairingEnabled {
		t.Fatal("pairingEnabled=true did not apply")
	}

	// Upstream down while loopback answers is Offline, not Live.
	u.applyStatus(&Status{Ok: true, PairCode: "654321", Upstream: json.RawMessage(`false`), Devices: []Device{}})
	if u.connection() != connOffline || connectionLabel(u.connection()) != "Offline" {
		t.Fatalf("downstream connection = %v", u.connection())
	}
	if !u.Online || u.Upstream {
		t.Fatalf("online/upstream flags should be true/false: %+v", u)
	}
	if len(u.Devices) != 0 {
		t.Fatalf("devices not replaced: %+v", u.Devices)
	}

	// Action notices survive a poll; poll notices clear on the next good poll.
	u.setActionNotice("Pair code copied.", noticeSuccess)
	u.applyStatus(&Status{Ok: true, PairCode: "111111", Upstream: json.RawMessage(`true`)})
	if u.Notice != "Pair code copied." || u.NoticeKind != noticeSuccess || u.NoticeSource != sourceAction {
		t.Fatalf("action notice was not preserved: %+v", u)
	}

	u.setPollFailure("Loopback unreachable — retrying…")
	if u.Online || u.Upstream || u.NoticeKind != noticeError || u.NoticeSource != sourcePoll {
		t.Fatalf("poll failure state = %+v", u)
	}
	if u.connection() != connOffline {
		t.Fatalf("poll failure connection = %v", u.connection())
	}
	u.applyStatus(&Status{Ok: true, PairCode: "222222", Upstream: json.RawMessage(`true`)})
	if u.Notice != "" || u.NoticeSource != sourceNone || u.NoticeKind != noticeInfo {
		t.Fatalf("poll notice not cleared: %+v", u)
	}
	if u.connection() != connLive {
		t.Fatalf("recovered connection = %v", u.connection())
	}

	u.setActionNotice("Oops", noticeError)
	u.setPollFailure("Server: bad")
	if u.Notice != "Server: bad" || u.NoticeKind != noticeError || u.NoticeSource != sourcePoll {
		t.Fatalf("poll failure should replace notice: %+v", u)
	}
}

func TestUIFormattingHelpers(t *testing.T) {
	if got := displayPairCode("123456"); got != "123 456" {
		t.Fatalf("displayPairCode = %q", got)
	}
	for _, bad := range []string{"", "12345", "1234567", "12a456", "123 45"} {
		if got := displayPairCode(bad); got != "------" {
			t.Errorf("displayPairCode(%q) = %q", bad, got)
		}
	}
	if got := tooltipFor("123456", false); got != "oc-phone-link: pair code 123456" {
		t.Fatalf("tooltip = %q", got)
	}
	if got := tooltipFor("123456", true); got != "oc-phone-link: pairing paused" {
		t.Fatalf("paused tooltip = %q", got)
	}
	if got := tooltipFor("", false); got != "oc-phone-link: offline" {
		t.Fatalf("offline tooltip = %q", got)
	}
	if got, ok := panelURL(41339, testOwner); !ok || got != "http://127.0.0.1:41339/?owner="+testOwner {
		t.Fatalf("panelURL = %q, %v", got, ok)
	}
	if got, ok := panelURL(41339, "abc 123&x=y/z"); !ok || got != "http://127.0.0.1:41339/?owner=abc+123%26x%3Dy%2Fz" {
		t.Fatalf("encoded panelURL = %q, %v", got, ok)
	}
	if got, ok := panelURL(41339, ""); ok || got != "" {
		t.Fatalf("empty owner panelURL = %q, %v", got, ok)
	}
	if got, ok := panelURL(41339, "   "); ok || got != "" {
		t.Fatalf("blank owner panelURL = %q, %v", got, ok)
	}
}

func TestRelativeLastSeen(t *testing.T) {
	now := time.UnixMilli(1_700_000_000_000)
	cases := []struct {
		name          string
		ms            int64
		wantLabel     string
		wantConnected bool
	}{
		{"zero", 0, "Never connected", false},
		{"negative", -10, "Never connected", false},
		{"just now", now.Add(-10 * time.Second).UnixMilli(), "Connected", true},
		{"sixty seconds", now.Add(-60 * time.Second).UnixMilli(), "Connected", true},
		{"sixty one seconds", now.Add(-61 * time.Second).UnixMilli(), "Last seen 1m ago", false},
		{"five minutes", now.Add(-5 * time.Minute).UnixMilli(), "Last seen 5m ago", false},
		{"future clock skew", now.Add(30 * time.Second).UnixMilli(), "Connected", true},
		{"two hours", now.Add(-2 * time.Hour).UnixMilli(), "Last seen 2h ago", false},
		{"fifty hours", now.Add(-50 * time.Hour).UnixMilli(), "Last seen 2d ago", false},
		{"seconds epoch", now.Add(-30 * time.Second).Unix(), "Connected", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			label, connected := relativeLastSeen(tc.ms, now)
			if label != tc.wantLabel || connected != tc.wantConnected {
				t.Fatalf("relativeLastSeen = %q, %v; want %q, %v", label, connected, tc.wantLabel, tc.wantConnected)
			}
		})
	}
}

func TestDeviceHelpersAndNewDeviceDiff(t *testing.T) {
	d := Device{Name: "Pixel 8", Device: "android", LastIP: "192.168.1.5", Issued: 1700000000000, LastUsed: 1700000060000, Key: "opaque-1"}
	if got := deviceTitle(d); got != "Pixel 8" {
		t.Fatalf("deviceTitle = %q", got)
	}
	if got := deviceID(d); got != "k:opaque-1" {
		t.Fatalf("deviceID = %q", got)
	}
	if field, value, ok := d.RevokeValue(); !ok || field != "key" || value != "opaque-1" {
		t.Fatalf("RevokeValue = %q %#v, %v", field, value, ok)
	}

	if got := deviceTitle(Device{}); got != "Phone" {
		t.Fatalf("empty deviceTitle = %q", got)
	}
	if got := deviceTitle(Device{Device: "android"}); got != "Phone" {
		t.Fatalf("device fallback title = %q", got)
	}

	idCases := []struct {
		d    Device
		want string
	}{
		{Device{H: "hh", Key: "", ID: "", HasIndex: true, Index: 1}, "h:hh"},
		{Device{ID: "idd", HasIndex: true, Index: 1}, "id:idd"},
		{Device{HasIndex: true, Index: 2}, "ix:2"},
		{Device{Name: "A", Device: "B", Issued: 7}, "d:A\x00B\x007"},
	}
	for _, tc := range idCases {
		if got := deviceID(tc.d); got != tc.want {
			t.Errorf("deviceID(%+v) = %q, want %q", tc.d, got, tc.want)
		}
	}
	for _, tc := range []struct {
		d         Device
		wantField string
		wantValue any
		ok        bool
	}{
		{Device{Key: "k", H: "h", ID: "i", HasIndex: true, Index: 3}, "id", "i", true},
		{Device{H: "h", ID: "  ", Key: "k", HasIndex: true, Index: 3}, "key", "k", true},
		{Device{H: "h", ID: "i", HasIndex: true, Index: 3}, "id", "i", true},
		{Device{Key: "k", H: "h", HasIndex: true, Index: 3}, "key", "k", true},
		{Device{H: "h", HasIndex: true, Index: 3}, "key", "h", true},
		{Device{ID: "i", HasIndex: true, Index: 3}, "id", "i", true},
		{Device{HasIndex: true, Index: 3}, "key", 3, true},
		{Device{Name: "n"}, "", nil, false},
	} {
		field, value, ok := tc.d.RevokeValue()
		if ok != tc.ok || field != tc.wantField || !reflect.DeepEqual(value, tc.wantValue) {
			t.Errorf("RevokeValue(%+v) = %q %#v, %v; want %q %#v, %v", tc.d, field, value, ok, tc.wantField, tc.wantValue, tc.ok)
		}
	}

	known := deviceIDSet([]Device{d, {Name: "Old", Key: "k-old"}})
	devices := []Device{d, {Name: "New", Key: "k-new"}, {Name: "New", Key: "k-new"}}
	fresh := diffNewDevices(known, devices)
	if len(fresh) != 1 || fresh[0].Key != "k-new" {
		t.Fatalf("fresh = %+v", fresh)
	}
	if fresh := diffNewDevices(deviceIDSet(devices), devices); len(fresh) != 0 {
		t.Fatalf("no fresh expected, got %+v", fresh)
	}
	if _, ok := known["k:opaque-1"]; !ok {
		t.Fatalf("known set missing device: %+v", known)
	}
}

func TestScrollAndActionHelpers(t *testing.T) {
	if got := clampScroll(-3, 6, 4); got != 0 {
		t.Fatalf("clamp negative = %d", got)
	}
	if got := clampScroll(1, 6, 4); got != 1 {
		t.Fatalf("clamp in range = %d", got)
	}
	if got := clampScroll(9, 6, 4); got != 2 {
		t.Fatalf("clamp high = %d", got)
	}
	if got := clampScroll(5, 2, 4); got != 0 {
		t.Fatalf("clamp short list = %d", got)
	}
	if got := clampScroll(2, 6, 0); got != 2 {
		t.Fatalf("clamp zero visible = %d", got)
	}
	if canScrollUp(0) || !canScrollUp(1) {
		t.Fatal("canScrollUp wrong")
	}
	if canScrollDown(0, visibleDeviceRows) || !canScrollDown(0, visibleDeviceRows+1) {
		t.Fatal("canScrollDown wrong at the 2-row threshold")
	}
	if !canScrollDown(1, visibleDeviceRows+2) || canScrollDown(visibleDeviceRows, visibleDeviceRows+2) {
		t.Fatal("canScrollDown wrong mid-list")
	}

	on := uiState{PairCode: "123456", PairingEnabled: true}
	if !canCopyCode(&on) || !canNewCode(&on) {
		t.Fatal("enabled pair state should allow copy/new")
	}
	paused := uiState{PairCode: "123456", PairingEnabled: false}
	if canCopyCode(&paused) || canNewCode(&paused) {
		t.Fatal("paused pair state must block copy/new")
	}
	invalid := uiState{PairCode: "12", PairingEnabled: true}
	if canCopyCode(&invalid) || !canNewCode(&invalid) {
		t.Fatal("invalid code copy/new wrong")
	}
	if canForgetAll(nil) || canForgetAll([]Device{}) || !canForgetAll([]Device{{Key: "k"}}) {
		t.Fatal("canForgetAll wrong")
	}

	now := time.Now()
	if unreachableExpired(time.Time{}, now, 10*time.Second) {
		t.Fatal("zero since should not expire")
	}
	if unreachableExpired(now, now.Add(9*time.Second), 10*time.Second) {
		t.Fatal("expired too early")
	}
	if !unreachableExpired(now, now.Add(10*time.Second), 10*time.Second) {
		t.Fatal("should expire at limit")
	}
}

func centerOf(r uiRect) (int32, int32) {
	return r.Left + r.width()/2, r.Top + r.height()/2
}

func rectsOverlap(a, b uiRect) bool {
	return a.Left < b.Right && b.Left < a.Right && a.Top < b.Bottom && b.Top < a.Bottom
}

func rectsInside(inner, outer uiRect) bool {
	return inner.Left >= outer.Left && inner.Top >= outer.Top && inner.Right <= outer.Right && inner.Bottom <= outer.Bottom
}

func assertDisjoint(t *testing.T, view string, rects []uiRect) {
	t.Helper()
	for i := 0; i < len(rects); i++ {
		for j := i + 1; j < len(rects); j++ {
			if rectsOverlap(rects[i], rects[j]) {
				t.Errorf("%s interactive rects %d and %d overlap: %+v %+v", view, i, j, rects[i], rects[j])
			}
		}
	}
}

func flyoutPoint(r uiRect) (int32, int32) {
	return r.Left + r.width()/2, r.Top + r.height()/2
}

func TestFlyoutLayoutBounds(t *testing.T) {
	if designWidth != 320 || designHeight != 260 {
		t.Fatalf("flyout design size = %dx%d, want 320x260", designWidth, designHeight)
	}
	if visibleDeviceRows != 2 {
		t.Fatalf("visible rows = %d, want 2", visibleDeviceRows)
	}
	cases := []struct {
		name  string
		dpi   uint32
		w, h  int32
		scale float64
	}{
		{"96 dpi", 96, 320, 260, 1},
		{"144 dpi", 144, 480, 390, 1.5},
		{"192 dpi", 192, 640, 520, 2},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			l := computeLayout(tc.w, tc.h, tc.dpi)
			if l.Scale != tc.scale || l.Width != tc.w || l.Height != tc.h {
				t.Fatalf("header = %+v", l)
			}
			window := uiRect{Left: 0, Top: 0, Right: l.Width, Bottom: l.Height}
			rects := map[string]uiRect{
				"Title": l.Title, "Pill": l.Pill, "Gear": l.Gear,
				"PairCard": l.PairCard, "CodeRect": l.CodeRect,
				"CopyCode": l.CopyCode, "NewCode": l.NewCode,
				"DevicesLabel": l.DevicesLabel, "ScrollUp": l.ScrollUp, "ScrollDown": l.ScrollDown,
				"ListCard": l.ListCard, "RowArea": l.RowArea, "EmptyLine": l.EmptyLine,
				"Notice":  l.Notice,
				"forget0": l.forgetRect(0), "forget1": l.forgetRect(1),
				"row0": l.rowBox(0), "row1": l.rowBox(1),
			}
			for name, r := range rects {
				if r.Right <= r.Left || r.Bottom <= r.Top {
					t.Errorf("%s empty rect: %+v", name, r)
					continue
				}
				if !rectsInside(r, window) {
					t.Errorf("%s outside flyout: %+v (%dx%d)", name, r, l.Width, l.Height)
				}
			}
			if !rectsInside(l.CodeRect, l.PairCard) || !rectsInside(l.CopyCode, l.PairCard) || !rectsInside(l.NewCode, l.PairCard) {
				t.Errorf("pair children escape card: %+v %+v %+v", l.CodeRect, l.CopyCode, l.NewCode)
			}
			if minCode := int32(44 * l.Scale); l.CodeRect.height() < minCode {
				t.Errorf("code rect height = %d, want >= %d", l.CodeRect.height(), minCode)
			}
			if l.CodeRect.Bottom > l.CopyCode.Top {
				t.Errorf("code overlaps buttons: %+v %+v", l.CodeRect, l.CopyCode)
			}
			if rectsOverlap(l.CopyCode, l.NewCode) {
				t.Errorf("pair buttons overlap: %+v %+v", l.CopyCode, l.NewCode)
			}
			if l.PairCard.Bottom > l.DevicesLabel.Top || l.DevicesLabel.Bottom > l.ListCard.Top {
				t.Errorf("main sections overlap: %+v %+v %+v", l.PairCard, l.DevicesLabel, l.ListCard)
			}
			if l.ListCard.Bottom > l.Notice.Top {
				t.Errorf("list overlaps notice: %+v %+v", l.ListCard, l.Notice)
			}
			if l.Notice.Bottom > l.Height {
				t.Errorf("notice clipped: %+v", l.Notice)
			}
			if !rectsInside(l.EmptyLine, l.ListCard) {
				t.Errorf("empty line escapes list: %+v", l.EmptyLine)
			}
			if rectsOverlap(l.DevicesLabel, l.ScrollUp) {
				t.Errorf("label overlaps chevrons: %+v %+v", l.DevicesLabel, l.ScrollUp)
			}
			for slot := 0; slot < visibleDeviceRows; slot++ {
				row := l.rowBox(slot)
				forget := l.forgetRect(slot)
				if !rectsInside(row, l.ListCard) || !rectsInside(forget, row) {
					t.Errorf("slot %d row/forget escapes list: %+v %+v", slot, row, forget)
				}
				if row.height() < int32(22*l.Scale) {
					t.Errorf("slot %d row too short: %+v", slot, row)
				}
			}
			if rectsOverlap(l.rowBox(0), l.rowBox(1)) || rectsOverlap(l.forgetRect(0), l.forgetRect(1)) {
				t.Error("two visible rows overlap")
			}

			minHit := int32(22 * l.Scale)
			for name, r := range map[string]uiRect{
				"Gear": l.Gear, "CopyCode": l.CopyCode, "NewCode": l.NewCode,
				"ScrollUp": l.ScrollUp, "ScrollDown": l.ScrollDown,
				"forget0": l.forgetRect(0), "forget1": l.forgetRect(1),
				"row0": l.rowBox(0), "row1": l.rowBox(1),
			} {
				if r.height() < minHit {
					t.Errorf("%s height = %d, want >= %d", name, r.height(), minHit)
				}
			}
			assertDisjoint(t, "main", []uiRect{
				l.Gear, l.CopyCode, l.NewCode, l.ScrollUp, l.ScrollDown,
				l.forgetRect(0), l.forgetRect(1),
			})

			// Settings overlay shares the same 320x260 window.
			settingsRects := map[string]uiRect{
				"SettingsCard": l.SettingsCard, "SettingsTitle": l.SettingsTitle, "BackBtn": l.BackBtn,
				"PauseRow": l.PauseRow, "PauseSwitch": l.PauseSwitch,
				"NotifyRow": l.NotifyRow, "NotifySwitch": l.NotifySwitch,
				"SettingsDivider": l.SettingsDivider,
				"ForgetTitle":     l.ForgetTitle, "ForgetAllBtn": l.ForgetAllBtn,
				"ConfirmTitle": l.ConfirmTitle, "ConfirmCancel": l.ConfirmCancel,
				"ConfirmForgetAll": l.ConfirmForgetAll,
			}
			for name, r := range settingsRects {
				if r.Right <= r.Left || r.Bottom <= r.Top {
					t.Errorf("settings %s empty: %+v", name, r)
					continue
				}
				if !rectsInside(r, window) {
					t.Errorf("settings %s outside flyout: %+v", name, r)
				}
			}
			for name, r := range map[string]uiRect{
				"SettingsTitle": l.SettingsTitle, "BackBtn": l.BackBtn, "PauseRow": l.PauseRow,
				"NotifyRow": l.NotifyRow, "SettingsDivider": l.SettingsDivider,
				"ForgetTitle": l.ForgetTitle, "ForgetAllBtn": l.ForgetAllBtn,
			} {
				if !rectsInside(r, l.SettingsCard) {
					t.Errorf("settings %s escapes card: %+v", name, r)
				}
			}
			if !rectsInside(l.PauseSwitch, l.PauseRow) || !rectsInside(l.NotifySwitch, l.NotifyRow) {
				t.Errorf("switches escape rows: %+v %+v", l.PauseSwitch, l.NotifySwitch)
			}
			if l.SettingsTitle.Bottom > l.PauseRow.Top || l.PauseRow.Bottom > l.NotifyRow.Top || l.NotifyRow.Bottom > l.SettingsDivider.Top {
				t.Errorf("settings vertical order broken: %+v %+v %+v %+v", l.SettingsTitle, l.PauseRow, l.NotifyRow, l.SettingsDivider)
			}
			if l.SettingsDivider.Bottom > l.ForgetTitle.Top {
				t.Errorf("divider overlaps forget row: %+v %+v", l.SettingsDivider, l.ForgetTitle)
			}
			if rectsOverlap(l.ForgetTitle, l.ForgetAllBtn) {
				t.Errorf("forget title overlaps button: %+v %+v", l.ForgetTitle, l.ForgetAllBtn)
			}
			if rectsOverlap(l.ConfirmTitle, l.ConfirmCancel) || rectsOverlap(l.ConfirmTitle, l.ConfirmForgetAll) {
				t.Errorf("confirm title overlaps buttons: %+v", l.ConfirmTitle)
			}
			if rectsOverlap(l.ConfirmCancel, l.ConfirmForgetAll) {
				t.Errorf("confirm buttons overlap: %+v %+v", l.ConfirmCancel, l.ConfirmForgetAll)
			}
			for name, r := range map[string]uiRect{
				"BackBtn": l.BackBtn, "PauseRow": l.PauseRow, "NotifyRow": l.NotifyRow,
				"ForgetAllBtn": l.ForgetAllBtn, "ConfirmCancel": l.ConfirmCancel,
				"ConfirmForgetAll": l.ConfirmForgetAll,
			} {
				if r.height() < minHit {
					t.Errorf("settings %s height = %d, want >= %d", name, r.height(), minHit)
				}
			}
			assertDisjoint(t, "settings", []uiRect{l.BackBtn, l.PauseRow, l.NotifyRow, l.ForgetAllBtn})
			assertDisjoint(t, "confirm", []uiRect{l.BackBtn, l.PauseRow, l.NotifyRow, l.ConfirmCancel, l.ConfirmForgetAll})
		})
	}
}

func TestFlyoutLayoutRectPrecision96(t *testing.T) {
	l := computeLayout(320, 260, 96)
	if l.PairCard != (uiRect{Left: 12, Top: 40, Right: 308, Bottom: 126}) {
		t.Fatalf("pair card = %+v", l.PairCard)
	}
	if l.ListCard != (uiRect{Left: 12, Top: 152, Right: 308, Bottom: 240}) {
		t.Fatalf("list card = %+v", l.ListCard)
	}
	if l.RowArea != (uiRect{Left: 16, Top: 156, Right: 304, Bottom: 238}) {
		t.Fatalf("row area = %+v", l.RowArea)
	}
	if l.SettingsCard != (uiRect{Left: 12, Top: 40, Right: 308, Bottom: 238}) {
		t.Fatalf("settings card = %+v", l.SettingsCard)
	}
	// 144 dpi doubles nothing on 320x260; scale 1.5 spot checks.
	s := computeLayout(480, 390, 144)
	if s.Gear.Left != 426 || s.Gear.Top != 14 || s.Gear.Right != 462 || s.Gear.Bottom != 50 {
		t.Fatalf("144dpi gear = %+v", s.Gear)
	}
	if s.CodeRect.height() < 66 {
		t.Fatalf("144dpi code height = %d", s.CodeRect.height())
	}
}

func TestFlyoutHitTargets(t *testing.T) {
	l := computeLayout(320, 260, 96)
	devices := []Device{
		{ID: "0123456789abcdef", Name: "Pixel 8", LastUsed: time.Now().UnixMilli()},
		{ID: "fedcba9876543210", Name: "Tablet", LastUsed: 0},
		{ID: "aaaabbbbccccdddd", Name: "Phone"},
	}
	main := []struct {
		name string
		r    uiRect
		want hitTarget
	}{
		{"gear", l.Gear, hitTarget{Kind: hitGear}},
		{"copy code", l.CopyCode, hitTarget{Kind: hitCopyCode}},
		{"new code", l.NewCode, hitTarget{Kind: hitNewCode}},
		{"scroll up", l.ScrollUp, hitTarget{Kind: hitScrollUp}},
		{"scroll down", l.ScrollDown, hitTarget{Kind: hitScrollDown}},
		{"forget slot 0", l.forgetRect(0), hitTarget{Kind: hitForgetDevice, Index: 0}},
		{"forget slot 1", l.forgetRect(1), hitTarget{Kind: hitForgetDevice, Index: 1}},
	}
	for _, tc := range main {
		x, y := flyoutPoint(tc.r)
		if got := hitTest(l, x, y, devices, 0, false, false); got != tc.want {
			t.Errorf("%s hit = %+v, want %+v", tc.name, got, tc.want)
		}
	}
	x, y := flyoutPoint(l.forgetRect(0))
	if got := hitTest(l, x, y, devices, 1, false, false); got != (hitTarget{Kind: hitForgetDevice, Index: 1}) {
		t.Errorf("scrolled forget = %+v", got)
	}
	x, y = flyoutPoint(l.forgetRect(1))
	if got := hitTest(l, x, y, devices[:1], 0, false, false); got.Kind != hitNone {
		t.Errorf("missing device row hit = %+v", got)
	}
	x, y = flyoutPoint(l.rowBox(0))
	if got := hitTest(l, x, y, devices, 0, false, false); got.Kind != hitNone {
		t.Errorf("row body should not be a hit target: %+v", got)
	}

	settings := []struct {
		name string
		r    uiRect
		want hitTarget
	}{
		{"back", l.BackBtn, hitTarget{Kind: hitBackButton}},
		{"pause", l.PauseRow, hitTarget{Kind: hitSettingPause}},
		{"notify", l.NotifyRow, hitTarget{Kind: hitSettingNotify}},
		{"forget all", l.ForgetAllBtn, hitTarget{Kind: hitForgetAll}},
	}
	for _, tc := range settings {
		x, y := flyoutPoint(tc.r)
		if got := hitTest(l, x, y, devices, 0, true, false); got != tc.want {
			t.Errorf("settings %s hit = %+v, want %+v", tc.name, got, tc.want)
		}
	}
	x, y = flyoutPoint(l.ConfirmForgetAll)
	if got := hitTest(l, x, y, devices, 0, true, true); got != (hitTarget{Kind: hitConfirmForgetAll}) {
		t.Errorf("confirm forget hit = %+v", got)
	}
	x, y = flyoutPoint(l.ConfirmCancel)
	if got := hitTest(l, x, y, devices, 0, true, true); got != (hitTarget{Kind: hitCancelForgetAll}) {
		t.Errorf("confirm cancel hit = %+v", got)
	}
	// Settings view never resolves the pair block targets.
	x, y = flyoutPoint(l.CopyCode)
	if got := hitTest(l, x, y, devices, 0, true, false); got.Kind == hitCopyCode || got.Kind == hitNewCode {
		t.Errorf("copy code reachable in settings: %+v", got)
	}
}

func TestFlyoutToggleBlurGrace(t *testing.T) {
	now := time.Unix(1700000000, 0)
	if shouldSuppressToggle(time.Time{}, now) {
		t.Fatal("no blur must not suppress a tray click")
	}
	if !shouldSuppressToggle(now.Add(-50*time.Millisecond), now) {
		t.Fatal("fresh blur should suppress the reopen")
	}
	if shouldSuppressToggle(now.Add(-toggleBlurGrace), now) {
		t.Fatal("expired blur must not suppress the click")
	}
	if shouldSuppressToggle(now.Add(time.Second), now) {
		t.Fatal("future blur stamp must not suppress the click")
	}
}

func TestFlyoutDismissRules(t *testing.T) {
	if !shouldHideOnBlur(false, false) {
		t.Fatal("blur should hide the plain flyout")
	}
	if shouldHideOnBlur(true, false) || shouldHideOnBlur(false, true) {
		t.Fatal("blur must not hide settings or confirm")
	}
	if !shouldDismissAfter(hitCopyCode, false, false) {
		t.Fatal("copy should dismiss")
	}
	if !shouldDismissAfter(hitForgetDevice, false, false) {
		t.Fatal("forget should dismiss")
	}
	for _, kind := range []hitKind{hitNewCode, hitSettingPause, hitSettingNotify, hitForgetAll, hitConfirmForgetAll, hitCancelForgetAll, hitBackButton, hitGear} {
		if shouldDismissAfter(kind, false, false) {
			t.Errorf("%v should keep the flyout open", kind)
		}
	}
	if shouldDismissAfter(hitCopyCode, true, false) || shouldDismissAfter(hitForgetDevice, false, true) {
		t.Fatal("settings/confirm must suppress dismissal")
	}
}

func TestFlyoutLabelsHideIdentifiers(t *testing.T) {
	d := Device{
		ID: "0123456789abcdef", Key: "k-secret", H: "hash-secret",
		Name: "Pixel 8", Device: "android", LastIP: "192.168.1.55",
		LastUsed: 1700000000000, Issued: 1700000000000,
	}
	now := time.UnixMilli(1700000180000)
	title := deviceTitle(d)
	status, connected := relativeLastSeen(d.LastUsed, now)
	if connected {
		t.Fatalf("old device reported connected: %q", status)
	}
	rendered := []string{title, status, tooltipFor("123456", false), connectionLabel(connLive), connectionLabel(connStarting), connectionLabel(connOffline)}
	for _, s := range rendered {
		if strings.Contains(s, d.ID) || strings.Contains(s, d.Key) || strings.Contains(s, d.H) || strings.Contains(s, d.LastIP) || strings.Contains(s, "192.168") {
			t.Fatalf("label leaks identifier: %q", s)
		}
	}
	if title != "Pixel 8" {
		t.Fatalf("title = %q", title)
	}
	if deviceTitle(Device{Device: "android"}) != "Phone" {
		t.Fatal("device fallback title wrong")
	}
	payloads := []string{displayPairCode("123456")}
	for _, s := range payloads {
		if strings.ContainsAny(s, "abcdef0123456789") && s != "123 456" {
			t.Fatalf("pair code label odd: %q", s)
		}
	}
	if status, connected := relativeLastSeen(1700000170000, now); !connected || status != "Connected" {
		t.Fatalf("recent device status = %q %v", status, connected)
	}
}

func TestFlyoutScrollWindow(t *testing.T) {
	devices := []Device{{Name: "A"}, {Name: "B"}, {Name: "C"}}
	got := clampScroll(0, len(devices), visibleDeviceRows)
	if got != 0 || !canScrollDown(got, len(devices)) || canScrollUp(got) {
		t.Fatalf("top scroll = %d", got)
	}
	got = clampScroll(1, len(devices), visibleDeviceRows)
	if got != 1 || canScrollDown(got, len(devices)) || !canScrollUp(got) {
		t.Fatalf("bottom scroll = %d", got)
	}
	if !canScrollDown(0, 3) || canScrollDown(0, 2) {
		t.Fatal("scroll threshold should be 3 devices for 2 rows")
	}
	if got := clampScroll(5, 1, visibleDeviceRows); got != 0 {
		t.Fatalf("single device scroll = %d", got)
	}
}

func TestTargetEnabled(t *testing.T) {
	app := &trayApp{ui: uiState{PairCode: "123456", PairingEnabled: true}}
	if !app.targetEnabled(hitTarget{Kind: hitCopyCode}) || !app.targetEnabled(hitTarget{Kind: hitNewCode}) {
		t.Fatal("copy/new should be enabled while pairing")
	}
	app.ui.PairingEnabled = false
	if app.targetEnabled(hitTarget{Kind: hitCopyCode}) || app.targetEnabled(hitTarget{Kind: hitNewCode}) {
		t.Fatal("copy/new should be disabled when paused")
	}
	app.ui.PairingEnabled = true
	app.ui.Devices = []Device{{Name: "No id"}}
	if app.targetEnabled(hitTarget{Kind: hitForgetAll}) != true {
		t.Fatal("forget all should enable with devices")
	}
	if app.targetEnabled(hitTarget{Kind: hitForgetDevice, Index: 0}) != true {
		t.Fatal("forget device click should stay enabled to explain missing key")
	}
	if app.targetEnabled(hitTarget{Kind: hitForgetDevice, Index: 5}) {
		t.Fatal("out-of-range forget should be disabled")
	}
	app.revokeInFlight = true
	if app.targetEnabled(hitTarget{Kind: hitForgetDevice, Index: 0}) || app.targetEnabled(hitTarget{Kind: hitForgetAll}) {
		t.Fatal("forget should be disabled while revoking")
	}
	app.revokeInFlight = false
	app.rotateInFlight = true
	if app.targetEnabled(hitTarget{Kind: hitNewCode}) {
		t.Fatal("new code should be disabled while rotating")
	}
	app.rotateInFlight = false
	app.pairingInFlight = true
	if app.targetEnabled(hitTarget{Kind: hitSettingPause}) {
		t.Fatal("pause row should be disabled while updating")
	}

	app2 := &trayApp{ui: uiState{Devices: make([]Device, 3), Scroll: 0}}
	if app2.targetEnabled(hitTarget{Kind: hitScrollUp}) || !app2.targetEnabled(hitTarget{Kind: hitScrollDown}) {
		t.Fatal("scroll enable at top wrong")
	}
	app2.ui.Scroll = 1
	if !app2.targetEnabled(hitTarget{Kind: hitScrollUp}) || app2.targetEnabled(hitTarget{Kind: hitScrollDown}) {
		t.Fatal("scroll enable at bottom wrong")
	}
	app3 := &trayApp{settingsOpen: true, confirmForgetAll: true}
	if !app3.targetEnabled(hitTarget{Kind: hitConfirmForgetAll}) || !app3.targetEnabled(hitTarget{Kind: hitCancelForgetAll}) {
		t.Fatal("confirm buttons should be enabled")
	}
	app3.revokeInFlight = true
	if app3.targetEnabled(hitTarget{Kind: hitConfirmForgetAll}) {
		t.Fatal("confirm forget all should disable while revoking")
	}
}

func TestGenerateIconPixels(t *testing.T) {
	const size = 32
	px := generateIconPixels(size)
	if len(px) != size*size*4 {
		t.Fatalf("len = %d, want %d", len(px), size*size*4)
	}
	alphaAt := func(x, y int) byte { return px[(y*size+x)*4+3] }
	if alphaAt(0, 0) != 0 || alphaAt(size-1, size-1) != 0 {
		t.Fatalf("corners should be transparent: %d %d", alphaAt(0, 0), alphaAt(size-1, size-1))
	}
	opaque, accent, glyph := 0, 0, 0
	centerAlpha := alphaAt(size/2, size/2)
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			i := (y*size + x) * 4
			b, g, r, a := px[i], px[i+1], px[i+2], px[i+3]
			if a > 200 {
				opaque++
				if b > 200 && g > 170 && g < 240 && r < 130 {
					accent++
				}
				if r < 40 && g < 50 && b < 60 {
					glyph++
				}
			}
		}
	}
	if opaque < size*size/3 {
		t.Fatalf("too few opaque pixels: %d", opaque)
	}
	if centerAlpha < 200 {
		t.Fatalf("center alpha = %d, want opaque glyph area", centerAlpha)
	}
	if accent == 0 || glyph == 0 {
		t.Fatalf("accent=%d glyph=%d; expected both brand cyan and dark chain glyph", accent, glyph)
	}

	small := generateIconPixels(4)
	if len(small) != 8*8*4 {
		t.Fatalf("clamped size len = %d, want %d", len(small), 8*8*4)
	}
	big := generateIconPixels(64)
	if len(big) != 64*64*4 {
		t.Fatalf("64px len = %d", len(big))
	}
}
