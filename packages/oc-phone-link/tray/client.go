package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultLoopbackPort   = 41339
	loopbackPortOffset    = 2
	EnvPortBase           = "OC_PHONE_LINK_PORT_BASE"
	EnvDataDir            = "OC_PHONE_LINK_DATA_DIR"
	DefaultRequestTimeout = 1500 * time.Millisecond
	maxResponseBytes      = 2 << 20
)

// ResolveLoopbackPort mirrors the beacon formula: a nonzero
// OC_PHONE_LINK_PORT_BASE shifts the loopback port by two; anything else uses
// the default port.
func ResolveLoopbackPort(getenv func(string) string) int {
	if getenv == nil {
		return DefaultLoopbackPort
	}
	raw := strings.TrimSpace(getenv(EnvPortBase))
	if raw == "" {
		return DefaultLoopbackPort
	}
	base, err := strconv.Atoi(raw)
	if err != nil || base == 0 {
		return DefaultLoopbackPort
	}
	port := base + loopbackPortOffset
	if port < 1 || port > 65535 {
		return DefaultLoopbackPort
	}
	return port
}

func ResolveDataDir(getenv func(string) string, getwd func() (string, error)) string {
	if getenv != nil {
		if dir := getenv(EnvDataDir); strings.TrimSpace(dir) != "" {
			return dir
		}
		if local := getenv("LOCALAPPDATA"); strings.TrimSpace(local) != "" {
			return filepath.Join(local, "OCPhoneLink")
		}
	}
	cwd := "."
	if getwd != nil {
		if dir, err := getwd(); err == nil && strings.TrimSpace(dir) != "" {
			cwd = dir
		}
	}
	return filepath.Join(cwd, "OCPhoneLink")
}

func StatePath(dataDir string) string {
	return filepath.Join(dataDir, "state.json")
}

func LoopbackBaseURL(port int) string {
	return "http://127.0.0.1:" + strconv.Itoa(port)
}

func isPairCode(s string) bool {
	if len(s) != 6 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func isHex32(s string) bool {
	if len(s) != 32 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') && (c < 'A' || c > 'F') {
			return false
		}
	}
	return true
}

// State is the small slice of state.json the tray needs. Owner is only ever
// placed in the Cookie header; it is never logged or displayed.
type State struct {
	PairCode string
	Owner    string
}

type StateError struct{ msg string }

func (e *StateError) Error() string { return e.msg }

func LoadState(path string) (*State, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, &StateError{msg: fmt.Sprintf("state unavailable: %v", err)}
	}
	var file struct {
		V        *int   `json:"v"`
		PairCode string `json:"pairCode"`
		Owner    string `json:"owner"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, &StateError{msg: "state.json is not valid JSON"}
	}
	if file.V == nil || *file.V != 6 {
		return nil, &StateError{msg: "state.json is not version 6"}
	}
	if !isPairCode(file.PairCode) {
		return nil, &StateError{msg: "state.json has no valid pairCode"}
	}
	if !isHex32(file.Owner) {
		return nil, &StateError{msg: "state.json has no valid owner"}
	}
	return &State{PairCode: file.PairCode, Owner: file.Owner}, nil
}

var ErrUnreachable = errors.New("loopback unreachable")

type APIError struct {
	StatusCode int
	Message    string
}

func (e *APIError) Error() string {
	if e.StatusCode > 0 && e.StatusCode != 200 {
		if e.Message != "" {
			return fmt.Sprintf("loopback returned %d: %s", e.StatusCode, e.Message)
		}
		return fmt.Sprintf("loopback returned HTTP %d", e.StatusCode)
	}
	if e.Message != "" {
		return e.Message
	}
	return "loopback request failed"
}

type Device struct {
	Key      string
	H        string
	ID       string
	Index    int
	HasIndex bool
	Name     string
	Device   string
	Issued   int64
	LastUsed int64
	LastIP   string
}

func (d *Device) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if bytes.Equal(trimmed, []byte("null")) {
		*d = Device{}
		return nil
	}
	var raw struct {
		Key      json.RawMessage `json:"key"`
		H        json.RawMessage `json:"h"`
		ID       json.RawMessage `json:"id"`
		Index    json.RawMessage `json:"index"`
		Name     json.RawMessage `json:"name"`
		Device   json.RawMessage `json:"device"`
		Issued   json.RawMessage `json:"issued"`
		LastUsed json.RawMessage `json:"lastUsed"`
		LastIP   json.RawMessage `json:"lastIp"`
	}
	if err := json.Unmarshal(trimmed, &raw); err != nil {
		return err
	}
	var err error
	if d.Key, err = rawString(raw.Key); err != nil {
		return fmt.Errorf("device.key: %w", err)
	}
	if d.H, err = rawString(raw.H); err != nil {
		return fmt.Errorf("device.h: %w", err)
	}
	if d.ID, err = rawString(raw.ID); err != nil {
		return fmt.Errorf("device.id: %w", err)
	}
	if d.Index, d.HasIndex, err = rawIndex(raw.Index); err != nil {
		return fmt.Errorf("device.index: %w", err)
	}
	if d.Name, err = rawString(raw.Name); err != nil {
		return fmt.Errorf("device.name: %w", err)
	}
	if d.Device, err = rawString(raw.Device); err != nil {
		return fmt.Errorf("device.device: %w", err)
	}
	if d.Issued, err = rawMillis(raw.Issued); err != nil {
		return fmt.Errorf("device.issued: %w", err)
	}
	if d.LastUsed, err = rawMillis(raw.LastUsed); err != nil {
		return fmt.Errorf("device.lastUsed: %w", err)
	}
	if d.LastIP, err = rawString(raw.LastIP); err != nil {
		return fmt.Errorf("device.lastIp: %w", err)
	}
	return nil
}

func rawString(raw json.RawMessage) (string, error) {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return "", nil
	}
	var s string
	if err := json.Unmarshal(t, &s); err == nil {
		return s, nil
	}
	var n json.Number
	if err := json.Unmarshal(t, &n); err == nil {
		return n.String(), nil
	}
	return "", errors.New("not a string")
}

func rawInt64Value(raw json.RawMessage) (int64, bool, error) {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return 0, false, nil
	}
	if len(t) > 0 && t[0] == '"' {
		var s string
		if err := json.Unmarshal(t, &s); err != nil {
			return 0, false, err
		}
		s = strings.TrimSpace(s)
		if s == "" {
			return 0, false, nil
		}
		if n, err := strconv.ParseInt(s, 10, 64); err == nil {
			return n, true, nil
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			return int64(f), true, nil
		}
		return 0, false, errors.New("not a number")
	}
	var n json.Number
	if err := json.Unmarshal(t, &n); err != nil {
		return 0, false, err
	}
	if i, err := n.Int64(); err == nil {
		return i, true, nil
	}
	if f, err := n.Float64(); err == nil {
		return int64(f), true, nil
	}
	return 0, false, errors.New("not a number")
}

func rawIndex(raw json.RawMessage) (int, bool, error) {
	v, ok, err := rawInt64Value(raw)
	if err != nil || !ok {
		return 0, false, err
	}
	return int(v), true, nil
}

func rawMillis(raw json.RawMessage) (int64, error) {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return 0, nil
	}
	if len(t) > 0 && t[0] == '"' {
		var s string
		if err := json.Unmarshal(t, &s); err != nil {
			return 0, err
		}
		s = strings.TrimSpace(s)
		if s == "" {
			return 0, nil
		}
		if n, err := strconv.ParseInt(s, 10, 64); err == nil {
			return n, nil
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			return int64(f), nil
		}
		if ts, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return ts.UnixMilli(), nil
		}
		return 0, errors.New("not a timestamp")
	}
	var n json.Number
	if err := json.Unmarshal(t, &n); err != nil {
		return 0, err
	}
	if i, err := n.Int64(); err == nil {
		return i, nil
	}
	if f, err := n.Float64(); err == nil {
		return int64(f), nil
	}
	return 0, errors.New("not a timestamp")
}

// RevokeValue returns the /revoke payload field and value for this device.
// Current beacons identify devices by the short id and expect {"id": ...};
// legacy records without an id fall back to the full key/hash under "key".
func (d Device) RevokeValue() (field string, value any, ok bool) {
	if id := strings.TrimSpace(d.ID); id != "" {
		return "id", id, true
	}
	if key := strings.TrimSpace(d.Key); key != "" {
		return "key", key, true
	}
	if h := strings.TrimSpace(d.H); h != "" {
		return "key", h, true
	}
	if d.HasIndex {
		return "key", d.Index, true
	}
	return "", nil, false
}

type Status struct {
	Ok             bool            `json:"ok"`
	Version        string          `json:"version"`
	PairCode       string          `json:"pairCode"`
	Devices        []Device        `json:"devices"`
	Upstream       json.RawMessage `json:"upstream"`
	PairingEnabled *bool           `json:"pairingEnabled"`
	LANURL         string          `json:"-"`
}

func (s *Status) PairingOn() bool {
	if s == nil || s.PairingEnabled == nil {
		return true
	}
	return *s.PairingEnabled
}

func (s *Status) UpstreamOnline() bool {
	if s == nil {
		return false
	}
	return upstreamOnline(s.Upstream)
}

type StatusResult struct {
	Status *Status
	Raw    []byte
}

type RotateResponse struct {
	Ok       bool   `json:"ok"`
	PairCode string `json:"pairCode"`
}

type RevokeResponse struct {
	Ok      bool   `json:"ok"`
	Error   string `json:"error"`
	Revoked any    `json:"revoked"`
}

type PairingResponse struct {
	Ok             bool  `json:"ok"`
	Enabled        *bool `json:"enabled"`
	PairingEnabled *bool `json:"pairingEnabled"`
	Error          string
}

func (p *PairingResponse) EnabledValue(fallback bool) bool {
	if p == nil {
		return fallback
	}
	if p.Enabled != nil {
		return *p.Enabled
	}
	if p.PairingEnabled != nil {
		return *p.PairingEnabled
	}
	return fallback
}

// Client speaks HTTP/1.1 directly over a loopback TCP socket. The tray only
// ever talks to 127.0.0.1, so pulling in net/http and crypto/tls would add
// megabytes to a small tray binary for no benefit.
type Client struct {
	BaseURL string
	Timeout time.Duration
}

func NewClient(baseURL string) *Client {
	return &Client{BaseURL: strings.TrimRight(baseURL, "/"), Timeout: DefaultRequestTimeout}
}

func (c *Client) timeout() time.Duration {
	if c.Timeout > 0 {
		return c.Timeout
	}
	return DefaultRequestTimeout
}

func ownerCookie(owner string) string {
	return "ocpl_owner=" + owner
}

func splitLoopbackBase(base string) (host, prefix string, err error) {
	b := strings.TrimRight(base, "/")
	if !strings.HasPrefix(b, "http://") {
		return "", "", errors.New("loopback URL must start with http://")
	}
	rest := strings.TrimPrefix(b, "http://")
	if i := strings.IndexByte(rest, '/'); i >= 0 {
		host, prefix = rest[:i], rest[i:]
	} else {
		host = rest
	}
	if host == "" {
		return "", "", errors.New("loopback URL has no host")
	}
	return host, prefix, nil
}

func readHTTPLine(br *bufio.Reader) (string, error) {
	line, err := br.ReadString('\n')
	if err != nil {
		return "", err
	}
	if len(line) > 16*1024 {
		return "", errors.New("HTTP line too long")
	}
	line = strings.TrimSuffix(line, "\n")
	line = strings.TrimSuffix(line, "\r")
	return line, nil
}

func parseHTTPStatus(line string) (int, error) {
	parts := strings.Fields(line)
	if len(parts) < 2 || !strings.HasPrefix(parts[0], "HTTP/") {
		return 0, errors.New("malformed status line")
	}
	code, err := strconv.Atoi(parts[1])
	if err != nil || code < 100 || code > 999 {
		return 0, errors.New("malformed status code")
	}
	return code, nil
}

func readChunkedBody(br *bufio.Reader, code int) ([]byte, error) {
	var out []byte
	for {
		line, err := readHTTPLine(br)
		if err != nil {
			return nil, &APIError{StatusCode: code, Message: "could not read response"}
		}
		if i := strings.IndexByte(line, ';'); i >= 0 {
			line = line[:i]
		}
		size, err := strconv.ParseInt(strings.TrimSpace(line), 16, 64)
		if err != nil || size < 0 {
			return nil, &APIError{StatusCode: code, Message: "could not read response"}
		}
		if size == 0 {
			for {
				trailer, err := readHTTPLine(br)
				if err != nil || trailer == "" {
					break
				}
			}
			return out, nil
		}
		if size > maxResponseBytes || int64(len(out)) > maxResponseBytes-size {
			return nil, &APIError{StatusCode: code, Message: "response too large"}
		}
		start := len(out)
		out = append(out, make([]byte, int(size))...)
		if _, err := io.ReadFull(br, out[start:]); err != nil {
			return nil, &APIError{StatusCode: code, Message: "could not read response"}
		}
		if _, err := readHTTPLine(br); err != nil {
			return nil, &APIError{StatusCode: code, Message: "could not read response"}
		}
	}
}

func (c *Client) do(method, path, owner string, payload []byte) ([]byte, error) {
	host, prefix, err := splitLoopbackBase(c.BaseURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnreachable, err)
	}
	timeout := c.timeout()
	conn, err := net.DialTimeout("tcp", host, timeout)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnreachable, err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	var req bytes.Buffer
	fmt.Fprintf(&req, "%s %s HTTP/1.1\r\n", method, prefix+path)
	fmt.Fprintf(&req, "Host: %s\r\n", host)
	fmt.Fprintf(&req, "Cookie: %s\r\n", ownerCookie(owner))
	req.WriteString("Accept: application/json\r\n")
	req.WriteString("User-Agent: oc-phone-link-tray\r\n")
	if payload != nil {
		req.WriteString("Content-Type: application/json\r\n")
		fmt.Fprintf(&req, "Content-Length: %d\r\n", len(payload))
	}
	req.WriteString("Connection: close\r\n\r\n")
	if payload != nil {
		req.Write(payload)
	}
	if _, err := conn.Write(req.Bytes()); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnreachable, err)
	}

	br := bufio.NewReaderSize(conn, 4096)
	statusLine, err := readHTTPLine(br)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnreachable, err)
	}
	code, err := parseHTTPStatus(statusLine)
	if err != nil {
		return nil, &APIError{Message: "invalid HTTP response"}
	}

	contentLength := int64(-1)
	chunked := false
	for headers := 0; ; headers++ {
		if headers > 256 {
			return nil, &APIError{StatusCode: code, Message: "could not read response"}
		}
		line, err := readHTTPLine(br)
		if err != nil {
			return nil, &APIError{StatusCode: code, Message: "could not read response"}
		}
		if line == "" {
			break
		}
		name, value, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(name)) {
		case "content-length":
			if n, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64); err == nil && n >= 0 {
				contentLength = n
			}
		case "transfer-encoding":
			if strings.Contains(strings.ToLower(value), "chunked") {
				chunked = true
			}
		}
	}

	var raw []byte
	if chunked {
		raw, err = readChunkedBody(br, code)
		if err != nil {
			return nil, err
		}
	} else if contentLength >= 0 {
		if contentLength > maxResponseBytes {
			return nil, &APIError{StatusCode: code, Message: "response too large"}
		}
		raw = make([]byte, int(contentLength))
		if _, err := io.ReadFull(br, raw); err != nil {
			return nil, &APIError{StatusCode: code, Message: "could not read response"}
		}
	} else {
		raw, err = io.ReadAll(io.LimitReader(br, maxResponseBytes+1))
		if err != nil {
			return nil, &APIError{StatusCode: code, Message: "could not read response"}
		}
		if len(raw) > maxResponseBytes {
			return nil, &APIError{StatusCode: code, Message: "response too large"}
		}
	}
	if code < 200 || code > 299 {
		return nil, &APIError{StatusCode: code, Message: errorMessage(raw)}
	}
	return raw, nil
}

func truncateText(s string, max int) string {
	fields := strings.Fields(s)
	s = strings.Join(fields, " ")
	r := []rune(s)
	if len(r) > max {
		return string(r[:max])
	}
	return s
}

func errorMessage(raw []byte) string {
	var e struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(raw, &e); err == nil {
		if msg := truncateText(e.Error, 200); msg != "" {
			return msg
		}
	}
	return truncateText(string(raw), 160)
}

func (c *Client) Status(owner string) (*StatusResult, error) {
	raw, err := c.do("GET", "/status", owner, nil)
	if err != nil {
		return nil, err
	}
	st, err := parseStatus(raw)
	if err != nil {
		return nil, err
	}
	return &StatusResult{Status: st, Raw: append([]byte(nil), raw...)}, nil
}

func (c *Client) Rotate(owner string) (*RotateResponse, error) {
	raw, err := c.do("POST", "/rotate", owner, []byte("{}"))
	if err != nil {
		return nil, err
	}
	var r RotateResponse
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, &APIError{StatusCode: 200, Message: "invalid rotate response"}
	}
	if !r.Ok {
		msg := errorMessage(raw)
		if msg == "" {
			msg = "rotate failed"
		}
		return nil, &APIError{StatusCode: 200, Message: msg}
	}
	if !isPairCode(r.PairCode) {
		return nil, &APIError{StatusCode: 200, Message: "rotate response missing pairCode"}
	}
	return &r, nil
}

func revokePayload(field string, value any) ([]byte, error) {
	switch field {
	case "id":
		s, ok := value.(string)
		s = strings.TrimSpace(s)
		if !ok || s == "" {
			return nil, errors.New("revoke target missing id")
		}
		return json.Marshal(map[string]any{"id": s})
	case "key":
		if s, ok := value.(string); ok {
			s = strings.TrimSpace(s)
			if s == "" {
				return nil, errors.New("revoke target missing key")
			}
			return json.Marshal(map[string]any{"key": s})
		}
		if value == nil {
			return nil, errors.New("revoke target missing key")
		}
		return json.Marshal(map[string]any{"key": value})
	default:
		return nil, errors.New("revoke target missing field")
	}
}

// Revoke forgets one device. Current beacons take {"id":"<16hex>"} or
// {"key":"<full sha256>"}; legacy devices without an id fall back to {"key": ...}.
func (c *Client) Revoke(owner, field string, value any) (*RevokeResponse, error) {
	payload, err := revokePayload(field, value)
	if err != nil {
		return nil, err
	}
	return c.postRevoke(owner, payload)
}

// RevokeAll forgets every paired device by sending an empty payload.
func (c *Client) RevokeAll(owner string) (*RevokeResponse, error) {
	return c.postRevoke(owner, []byte("{}"))
}

func (c *Client) postRevoke(owner string, payload []byte) (*RevokeResponse, error) {
	raw, err := c.do("POST", "/revoke", owner, payload)
	if err != nil {
		return nil, err
	}
	var r RevokeResponse
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, &APIError{StatusCode: 200, Message: "invalid revoke response"}
	}
	if !r.Ok {
		msg := errorMessage(raw)
		if msg == "" {
			msg = "revoke failed"
		}
		return nil, &APIError{StatusCode: 200, Message: msg}
	}
	return &r, nil
}

func (c *Client) SetPairing(owner string, enabled bool) (*PairingResponse, error) {
	payload, _ := json.Marshal(map[string]any{"enabled": enabled})
	raw, err := c.do("POST", "/pairing", owner, payload)
	if err != nil {
		return nil, err
	}
	var r PairingResponse
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, &APIError{StatusCode: 200, Message: "invalid pairing response"}
	}
	if !r.Ok {
		msg := errorMessage(raw)
		if msg == "" {
			msg = "pairing update failed"
		}
		return nil, &APIError{StatusCode: 200, Message: msg}
	}
	return &r, nil
}

func parseStatus(raw []byte) (*Status, error) {
	var s Status
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, &APIError{StatusCode: 200, Message: "invalid status JSON"}
	}
	if !s.Ok {
		msg := errorMessage(raw)
		if msg == "" {
			msg = "status not ok"
		}
		return nil, &APIError{StatusCode: 200, Message: msg}
	}
	if !isPairCode(s.PairCode) {
		return nil, &APIError{StatusCode: 200, Message: "status missing pairCode"}
	}
	if s.Devices == nil {
		s.Devices = []Device{}
	}
	s.LANURL = extractLAN(raw)
	return &s, nil
}

func upstreamOnline(raw json.RawMessage) bool {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return false
	}
	var b bool
	if err := json.Unmarshal(t, &b); err == nil {
		return b
	}
	var s string
	if err := json.Unmarshal(t, &s); err == nil {
		return truthyWord(s)
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(t, &obj); err == nil {
		for _, k := range []string{"ok", "online", "connected", "up", "reachable", "live"} {
			if v, ok := obj[k]; ok {
				var bv bool
				if json.Unmarshal(v, &bv) == nil {
					return bv
				}
				var sv string
				if json.Unmarshal(v, &sv) == nil && truthyWord(sv) {
					return true
				}
			}
		}
		for _, k := range []string{"state", "status"} {
			if v, ok := obj[k]; ok {
				var sv string
				if json.Unmarshal(v, &sv) == nil {
					return truthyWord(sv)
				}
			}
		}
	}
	return false
}

func truthyWord(s string) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "true", "up", "online", "ok", "connected", "live", "reachable", "running":
		return true
	}
	return false
}

// extractLAN builds the manual PC address from the LAN host in status
// url/urls/lan fields and the dedicated httpsPort. The proxy port is never used:
// status urls point at the proxy, which phones must not be given as the manual
// address. When httpsPort is missing or invalid, no address is returned.
func extractLAN(raw []byte) string {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return ""
	}
	httpsPort, ok := parsePortNumber(m["httpsPort"])
	if !ok {
		return ""
	}
	host := firstLANHost(m)
	if host == "" {
		return ""
	}
	if strings.Contains(host, ":") {
		return "https://[" + host + "]:" + strconv.Itoa(httpsPort)
	}
	return "https://" + host + ":" + strconv.Itoa(httpsPort)
}

func parsePortNumber(raw json.RawMessage) (int, bool) {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return 0, false
	}
	if t[0] == '"' {
		var s string
		if err := json.Unmarshal(t, &s); err != nil {
			return 0, false
		}
		t = []byte(strings.TrimSpace(s))
	}
	n, err := strconv.Atoi(string(t))
	if err != nil || n < 1 || n > 65535 {
		return 0, false
	}
	return n, true
}

func firstLANHost(m map[string]json.RawMessage) string {
	keys := []string{
		"url", "urls", "lan", "lanUrl", "lanURL", "lan_url",
		"lanAddress", "lan_address", "manualAddress", "address", "addresses", "lanUrls",
	}
	for _, k := range keys {
		v, ok := m[k]
		if !ok {
			continue
		}
		if host := lanHostFromValue(v, 0); host != "" {
			return host
		}
	}
	return ""
}

func lanHostFromValue(raw json.RawMessage, depth int) string {
	if depth > 3 {
		return ""
	}
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return ""
	}
	var s string
	if err := json.Unmarshal(t, &s); err == nil {
		return lanHostFromString(s)
	}
	var arr []json.RawMessage
	if err := json.Unmarshal(t, &arr); err == nil {
		for _, item := range arr {
			if host := lanHostFromValue(item, depth+1); host != "" {
				return host
			}
		}
		return ""
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(t, &obj); err == nil {
		for _, k := range []string{"url", "urls", "lan", "lanUrl", "lanURL", "lanAddress", "address", "addr", "host", "hostname"} {
			if v, ok := obj[k]; ok {
				if host := lanHostFromValue(v, depth+1); host != "" {
					return host
				}
			}
		}
	}
	return ""
}

func lanHostFromString(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	var u *url.URL
	var err error
	if strings.Contains(s, "://") {
		u, err = url.Parse(s)
	} else {
		if ip := net.ParseIP(strings.Trim(s, "[]")); ip != nil {
			if isLoopbackHost(strings.Trim(s, "[]")) {
				return ""
			}
			return strings.Trim(s, "[]")
		}
		u, err = url.Parse("https://" + s)
	}
	if err != nil || u == nil {
		return ""
	}
	host := strings.Trim(strings.TrimSpace(u.Hostname()), "[]")
	host = strings.TrimSuffix(host, ".")
	if host == "" || isLoopbackHost(host) {
		return ""
	}
	return host
}

func isLoopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.Trim(strings.TrimSpace(host), "[]"), "."))
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return ip.IsLoopback() || ip.IsUnspecified()
	}
	return false
}

func runCheck(statePath string, client *Client, stdout, stderr io.Writer) int {
	st, err := LoadState(statePath)
	if err != nil {
		writeCheckError(stderr, err)
		return 1
	}
	res, err := client.Status(st.Owner)
	if err != nil {
		writeCheckError(stderr, err)
		return 1
	}
	if _, err := stdout.Write(res.Raw); err != nil {
		writeCheckError(stderr, fmt.Errorf("write status: %w", err))
		return 1
	}
	if len(res.Raw) == 0 || res.Raw[len(res.Raw)-1] != '\n' {
		if _, err := stdout.Write([]byte("\n")); err != nil {
			return 1
		}
	}
	return 0
}

func writeCheckError(w io.Writer, err error) {
	msg := "unknown error"
	if err != nil {
		msg = err.Error()
	}
	b, _ := json.Marshal(struct {
		Ok    bool   `json:"ok"`
		Error string `json:"error"`
	}{Ok: false, Error: msg})
	_, _ = w.Write(append(b, '\n'))
}
