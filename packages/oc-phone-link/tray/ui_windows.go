package main

import (
	"errors"
	"fmt"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	appWindowTitle       = "oc-phone-link"
	windowClassName      = "OCPhoneLinkTrayWindow"
	trayMutexName        = `Local\oc-phone-link-tray`
	trayIconID           = 1
	timerPollID          = 1
	pollIntervalMs       = 2000
	unreachableExitAfter = 10 * time.Second
	visibleDeviceRows    = 2
	designWidth          = 320
	designHeight         = 260
)

const (
	WM_NULL           = 0x0000
	WM_DESTROY        = 0x0002
	WM_KILLFOCUS      = 0x0008
	WM_KEYDOWN        = 0x0100
	VK_ESCAPE         = 0x001B
	WM_PAINT          = 0x000F
	WM_CLOSE          = 0x0010
	WM_ERASEBKGND     = 0x0014
	WM_SETCURSOR      = 0x0020
	WM_CONTEXTMENU    = 0x007B
	WM_COMMAND        = 0x0111
	WM_TIMER          = 0x0113
	WM_MOUSEMOVE      = 0x0200
	WM_LBUTTONDOWN    = 0x0201
	WM_LBUTTONUP      = 0x0202
	WM_LBUTTONDBLCLK  = 0x0203
	WM_RBUTTONUP      = 0x0205
	WM_MOUSEWHEEL     = 0x020A
	WM_CAPTURECHANGED = 0x0215
	WM_MOUSELEAVE     = 0x02A3
	WM_DPICHANGED     = 0x02E0
	WM_APP            = 0x8000
	wmTrayIcon        = WM_APP + 1
	wmAppPoll         = WM_APP + 2
	wmAppRotate       = WM_APP + 3
	wmAppRevoke       = WM_APP + 4
	wmAppPairing      = WM_APP + 5
)

const (
	NIM_ADD    = 0
	NIM_MODIFY = 1
	NIM_DELETE = 2

	NIF_MESSAGE = 0x00000001
	NIF_ICON    = 0x00000002
	NIF_TIP     = 0x00000004
	NIF_INFO    = 0x00000010

	NIIF_INFO               = 0x00000001
	NIIF_NOSOUND            = 0x00000010
	NIIF_RESPECT_QUIET_TIME = 0x00000080

	MF_STRING    = 0x00000000
	MF_GRAYED    = 0x00000001
	MF_SEPARATOR = 0x00000800

	TPM_RIGHTBUTTON = 0x0002
	TPM_RETURNCMD   = 0x0100

	menuOpen        = 1
	menuCopyCode    = 2
	menuNewCode     = 3
	menuTogglePause = 4
	menuOpenPanel   = 5
	menuExit        = 6

	WS_POPUP         = 0x80000000
	WS_EX_TOOLWINDOW = 0x00000080
	WS_EX_TOPMOST    = 0x00000008

	SW_HIDE       = 0
	SW_SHOWNORMAL = 1
	SW_SHOW       = 5

	SWP_NOZORDER   = 0x0004
	SWP_NOACTIVATE = 0x0004

	SPI_GETWORKAREA = 0x0030
	SM_CXICON       = 11
	SM_CYICON       = 12
	SM_CXSMICON     = 49
	SM_CYSMICON     = 50

	IDC_ARROW = 32512
	IDC_HAND  = 32649

	ICON_SMALL = 0
	ICON_BIG   = 1

	DT_LEFT         = 0x00000000
	DT_CENTER       = 0x00000001
	DT_RIGHT        = 0x00000002
	DT_VCENTER      = 0x00000004
	DT_WORDBREAK    = 0x00000010
	DT_SINGLELINE   = 0x00000020
	DT_NOPREFIX     = 0x00000800
	DT_END_ELLIPSIS = 0x00008000
	DT_TOP          = 0x00000000

	TRANSPARENT       = 1
	PS_SOLID          = 0
	NULL_PEN          = 8
	SRCCOPY           = 0x00CC0020
	FW_NORMAL         = 400
	FW_SEMIBOLD       = 600
	FW_BOLD           = 700
	CLEARTYPE_QUALITY = 5
	DEFAULT_CHARSET   = 1

	TME_LEAVE = 0x00000002
	HTCLIENT  = 1

	CF_UNICODETEXT = 13
	GMEM_MOVEABLE  = 0x0002

	ERROR_ALREADY_EXISTS = 183

	dwmwaUseImmersiveDarkMode    = 20
	dwmwaUseImmersiveDarkModeOld = 19
)

type wndClassExW struct {
	CbSize     uint32
	Style      uint32
	WndProc    uintptr
	ClsExtra   int32
	WndExtra   int32
	Instance   uintptr
	Icon       uintptr
	Cursor     uintptr
	Background uintptr
	MenuName   *uint16
	ClassName  *uint16
	IconSm     uintptr
}

type point struct {
	X int32
	Y int32
}

type rect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
}

type sizeStruct struct {
	Cx int32
	Cy int32
}

type msgStruct struct {
	Hwnd     uintptr
	Message  uint32
	WParam   uintptr
	LParam   uintptr
	Time     uint32
	Pt       point
	LPrivate uint32
}

type paintStruct struct {
	Hdc         uintptr
	FErase      int32
	RcPaint     rect
	FRestore    int32
	FIncUpdate  int32
	RgbReserved [32]byte
}

type trackMouseEvent struct {
	CbSize      uint32
	DwFlags     uint32
	HwndTrack   uintptr
	DwHoverTime uint32
}

type notifyIconDataW struct {
	CbSize           uint32
	Hwnd             uintptr
	UID              uint32
	UFlags           uint32
	UCallbackMessage uint32
	HIcon            uintptr
	SzTip            [128]uint16
	DwState          uint32
	DwStateMask      uint32
	SzInfo           [256]uint16
	UVersion         uint32
	SzInfoTitle      [64]uint16
	DwInfoFlags      uint32
	GuidItem         [16]byte
	HBalloonIcon     uintptr
}

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")

	pRegisterClassExW              = user32.NewProc("RegisterClassExW")
	pCreateWindowExW               = user32.NewProc("CreateWindowExW")
	pDefWindowProcW                = user32.NewProc("DefWindowProcW")
	pGetMessageW                   = user32.NewProc("GetMessageW")
	pTranslateMessage              = user32.NewProc("TranslateMessage")
	pDispatchMessageW              = user32.NewProc("DispatchMessageW")
	pPostQuitMessage               = user32.NewProc("PostQuitMessage")
	pPostMessageW                  = user32.NewProc("PostMessageW")
	pDestroyWindow                 = user32.NewProc("DestroyWindow")
	pShowWindow                    = user32.NewProc("ShowWindow")
	pSetForegroundWindow           = user32.NewProc("SetForegroundWindow")
	pGetClientRect                 = user32.NewProc("GetClientRect")
	pBeginPaint                    = user32.NewProc("BeginPaint")
	pEndPaint                      = user32.NewProc("EndPaint")
	pInvalidateRect                = user32.NewProc("InvalidateRect")
	pDrawTextW                     = user32.NewProc("DrawTextW")
	pLoadCursorW                   = user32.NewProc("LoadCursorW")
	pSetCursor                     = user32.NewProc("SetCursor")
	pGetSystemMetrics              = user32.NewProc("GetSystemMetrics")
	pSetWindowPos                  = user32.NewProc("SetWindowPos")
	pSetCapture                    = user32.NewProc("SetCapture")
	pReleaseCapture                = user32.NewProc("ReleaseCapture")
	pTrackMouseEvent               = user32.NewProc("TrackMouseEvent")
	pSetTimer                      = user32.NewProc("SetTimer")
	pKillTimer                     = user32.NewProc("KillTimer")
	pRegisterWindowMessageW        = user32.NewProc("RegisterWindowMessageW")
	pSystemParametersInfoW         = user32.NewProc("SystemParametersInfoW")
	pOpenClipboard                 = user32.NewProc("OpenClipboard")
	pEmptyClipboard                = user32.NewProc("EmptyClipboard")
	pSetClipboardData              = user32.NewProc("SetClipboardData")
	pCloseClipboard                = user32.NewProc("CloseClipboard")
	pCreatePopupMenu               = user32.NewProc("CreatePopupMenu")
	pAppendMenuW                   = user32.NewProc("AppendMenuW")
	pTrackPopupMenu                = user32.NewProc("TrackPopupMenu")
	pDestroyMenu                   = user32.NewProc("DestroyMenu")
	pGetCursorPos                  = user32.NewProc("GetCursorPos")
	pGetDpiForWindow               = user32.NewProc("GetDpiForWindow")
	pSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
	pSetProcessDPIAware            = user32.NewProc("SetProcessDPIAware")
	pSendMessageW                  = user32.NewProc("SendMessageW")

	pCreateCompatibleDC     = gdi32.NewProc("CreateCompatibleDC")
	pCreateCompatibleBitmap = gdi32.NewProc("CreateCompatibleBitmap")
	pSelectObject           = gdi32.NewProc("SelectObject")
	pDeleteObject           = gdi32.NewProc("DeleteObject")
	pDeleteDC               = gdi32.NewProc("DeleteDC")
	pBitBlt                 = gdi32.NewProc("BitBlt")
	pCreateSolidBrush       = gdi32.NewProc("CreateSolidBrush")
	pCreatePen              = gdi32.NewProc("CreatePen")
	pGetStockObject         = gdi32.NewProc("GetStockObject")
	pSetBkMode              = gdi32.NewProc("SetBkMode")
	pSetTextColor           = gdi32.NewProc("SetTextColor")
	pRoundRect              = gdi32.NewProc("RoundRect")
	pFillRect               = user32.NewProc("FillRect")
	pCreateFontW            = gdi32.NewProc("CreateFontW")

	pCreateMutexW     = kernel32.NewProc("CreateMutexW")
	pCloseHandle      = kernel32.NewProc("CloseHandle")
	pGetModuleHandleW = kernel32.NewProc("GetModuleHandleW")
	pGlobalAlloc      = kernel32.NewProc("GlobalAlloc")
	pGlobalLock       = kernel32.NewProc("GlobalLock")
	pGlobalUnlock     = kernel32.NewProc("GlobalUnlock")
	pGlobalFree       = kernel32.NewProc("GlobalFree")
	pSetLastError     = kernel32.NewProc("SetLastError")

	pShellNotifyIconW = shell32.NewProc("Shell_NotifyIconW")
	pShellExecuteW    = shell32.NewProc("ShellExecuteW")

	pDwmSetWindowAttribute = dwmapi.NewProc("DwmSetWindowAttribute")
)

var (
	currentApp *trayApp
	wndProcCB  = syscall.NewCallback(wndProc)
)

// Colors are COLORREF values: 0x00BBGGRR.
func colorRef(r, g, b uint32) uint32 { return r | g<<8 | b<<16 }

var (
	colBg                = colorRef(0x0E, 0x14, 0x1A)
	colCard              = colorRef(0x16, 0x21, 0x2B)
	colCardBorder        = colorRef(0x25, 0x35, 0x43)
	colRowHover          = colorRef(0x1C, 0x2B, 0x37)
	colAccent            = colorRef(0x4D, 0xD4, 0xE8)
	colAccentHover       = colorRef(0x6B, 0xDF, 0xF0)
	colAccentPressed     = colorRef(0x3A, 0xBC, 0xD0)
	colText              = colorRef(0xE8, 0xF1, 0xF5)
	colMuted             = colorRef(0x8A, 0xA0, 0xAE)
	colDim               = colorRef(0x4E, 0x62, 0x70)
	colGreen             = colorRef(0x5A, 0xD6, 0x9A)
	colRed               = colorRef(0xF2, 0x6D, 0x6D)
	colRedSoft           = colorRef(0xFF, 0x9A, 0x9A)
	colDangerBg          = colorRef(0x2E, 0x1A, 0x1E)
	colDangerBgHover     = colorRef(0x42, 0x22, 0x27)
	colDangerBorder      = colorRef(0x7A, 0x3A, 0x40)
	colDangerBorderHover = colorRef(0xC8, 0x50, 0x58)
	colOnAccent          = colorRef(0x07, 0x13, 0x18)
	colButtonBg          = colorRef(0x1B, 0x29, 0x35)
	colButtonHover       = colorRef(0x23, 0x35, 0x44)
	colButtonPressed     = colorRef(0x15, 0x21, 0x2B)
	colButtonBorder      = colorRef(0x2C, 0x3E, 0x4E)
	colButtonBorderHover = colorRef(0x3E, 0x58, 0x6C)
	colPillBgLive        = colorRef(0x12, 0x2A, 0x24)
	colPillBgStarting    = colorRef(0x1A, 0x25, 0x30)
	colPillBgOffline     = colorRef(0x2C, 0x1A, 0x1E)
	colSwitchOff         = colorRef(0x2A, 0x3A, 0x48)
	colSwitchKnob        = colorRef(0xE8, 0xF1, 0xF5)
	colDivider           = colorRef(0x25, 0x33, 0x40)
)

type connectionState int

const (
	connStarting connectionState = iota
	connLive
	connOffline
)

type noticeKind int

const (
	noticeInfo noticeKind = iota
	noticeSuccess
	noticeError
)

type noticeSource int

const (
	sourceNone noticeSource = iota
	sourcePoll
	sourceAction
)

type uiState struct {
	PairCode         string
	Devices          []Device
	Version          string
	Online           bool
	Upstream         bool
	HasStatus        bool
	PairingEnabled   bool
	Notice           string
	NoticeKind       noticeKind
	NoticeSource     noticeSource
	Scroll           int
	NotifyNewDevices bool
}

func newUIState() uiState {
	return uiState{PairingEnabled: true, NotifyNewDevices: true}
}

func (u *uiState) connection() connectionState {
	if u.Online && u.Upstream {
		return connLive
	}
	if !u.HasStatus {
		return connStarting
	}
	return connOffline
}

func connectionLabel(st connectionState) string {
	switch st {
	case connLive:
		return "Live"
	case connStarting:
		return "Starting"
	default:
		return "Offline"
	}
}

func (u *uiState) applyStatus(s *Status) {
	u.Online = true
	u.HasStatus = true
	u.Upstream = s.UpstreamOnline()
	u.PairCode = s.PairCode
	u.Version = s.Version
	if s.PairingEnabled != nil {
		u.PairingEnabled = *s.PairingEnabled
	}
	u.Devices = append([]Device(nil), s.Devices...)
	if u.NoticeSource == sourcePoll {
		u.Notice = ""
		u.NoticeKind = noticeInfo
		u.NoticeSource = sourceNone
	}
	u.reconcileScroll()
}

func (u *uiState) setPollFailure(msg string) {
	u.Online = false
	u.Upstream = false
	u.HasStatus = true
	u.Notice = msg
	u.NoticeKind = noticeError
	u.NoticeSource = sourcePoll
}

func (u *uiState) setActionNotice(msg string, kind noticeKind) {
	u.Notice = msg
	u.NoticeKind = kind
	u.NoticeSource = sourceAction
}

func (u *uiState) reconcileScroll() {
	u.Scroll = clampScroll(u.Scroll, len(u.Devices), visibleDeviceRows)
}

func clampScroll(scroll, count, visible int) int {
	if visible < 1 {
		visible = 1
	}
	maxScroll := count - visible
	if maxScroll < 0 {
		maxScroll = 0
	}
	if scroll < 0 {
		return 0
	}
	if scroll > maxScroll {
		return maxScroll
	}
	return scroll
}

func displayPairCode(code string) string {
	if !isPairCode(code) {
		return "------"
	}
	return code[:3] + " " + code[3:]
}

func tooltipFor(pairCode string, paused bool) string {
	if paused {
		return "oc-phone-link: pairing paused"
	}
	if isPairCode(pairCode) {
		return "oc-phone-link: pair code " + pairCode
	}
	return "oc-phone-link: offline"
}

func panelURL(port int, owner string) (string, bool) {
	owner = strings.TrimSpace(owner)
	if owner == "" {
		return "", false
	}
	return "http://127.0.0.1:" + strconv.Itoa(port) + "/?owner=" + url.QueryEscape(owner), true
}

func normalizeEpochMillis(v int64) int64 {
	if v <= 0 {
		return 0
	}
	if v < 100_000_000_000 {
		return v * 1000
	}
	return v
}

// relativeLastSeen returns a status label and whether the device counts as
// currently connected (last used within about a minute).
func relativeLastSeen(ms int64, now time.Time) (string, bool) {
	ms = normalizeEpochMillis(ms)
	if ms <= 0 {
		return "Never connected", false
	}
	delta := now.Sub(time.UnixMilli(ms))
	if delta <= 60*time.Second {
		return "Connected", true
	}
	minutes := int(delta / time.Minute)
	if minutes < 1 {
		minutes = 1
	}
	if minutes < 60 {
		return fmt.Sprintf("Last seen %dm ago", minutes), false
	}
	hours := minutes / 60
	if hours < 24 {
		return fmt.Sprintf("Last seen %dh ago", hours), false
	}
	days := hours / 24
	return fmt.Sprintf("Last seen %dd ago", days), false
}

func deviceTitle(d Device) string {
	if s := strings.TrimSpace(d.Name); s != "" {
		return s
	}
	return "Phone"
}

func deviceID(d Device) string {
	if d.Key != "" {
		return "k:" + d.Key
	}
	if d.H != "" {
		return "h:" + d.H
	}
	if d.ID != "" {
		return "id:" + d.ID
	}
	if d.HasIndex {
		return "ix:" + strconv.Itoa(d.Index)
	}
	return fmt.Sprintf("d:%s\x00%s\x00%d", d.Name, d.Device, d.Issued)
}

func deviceIDSet(devices []Device) map[string]struct{} {
	set := make(map[string]struct{}, len(devices))
	for _, d := range devices {
		set[deviceID(d)] = struct{}{}
	}
	return set
}

func diffNewDevices(known map[string]struct{}, devices []Device) []Device {
	var fresh []Device
	seen := make(map[string]struct{}, len(devices))
	for _, d := range devices {
		id := deviceID(d)
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		if _, ok := known[id]; !ok {
			fresh = append(fresh, d)
		}
	}
	return fresh
}

func canCopyCode(u *uiState) bool {
	return u.PairingEnabled && isPairCode(u.PairCode)
}

func canNewCode(u *uiState) bool {
	return u.PairingEnabled
}

func canForgetAll(devices []Device) bool {
	return len(devices) > 0
}

func canScrollUp(scroll int) bool {
	return scroll > 0
}

func canScrollDown(scroll, count int) bool {
	return scroll+visibleDeviceRows < count
}

func unreachableExpired(since, now time.Time, limit time.Duration) bool {
	if since.IsZero() {
		return false
	}
	return now.Sub(since) >= limit
}

type uiRect struct {
	Left, Top, Right, Bottom int32
}

func (r uiRect) contains(x, y int32) bool {
	return x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom
}

func (r uiRect) width() int32  { return r.Right - r.Left }
func (r uiRect) height() int32 { return r.Bottom - r.Top }

// layout is the single source of geometry for the 320x260 flyout. Both views
// share the header; the settings overlay reuses the same window and card area.
type layout struct {
	Scale                                float64
	Width, Height                        int32
	Title, Pill, Gear                    uiRect
	PairCard, CodeRect                   uiRect
	CopyCode, NewCode                    uiRect
	DevicesLabel                         uiRect
	ScrollUp, ScrollDown                 uiRect
	ListCard, RowArea                    uiRect
	EmptyLine                            uiRect
	RowH, RowBoxH, ForgetW, ForgetH      int32
	RowInset, RowGap                     int32
	RowTitleTop, RowTitleH               int32
	RowStatusTop, RowStatusH             int32
	SettingsCard, SettingsTitle, BackBtn uiRect
	PauseRow, PauseSwitch                uiRect
	NotifyRow, NotifySwitch              uiRect
	SettingsDivider                      uiRect
	ForgetAllBtn, ConfirmCancel          uiRect
	ConfirmForgetAll                     uiRect
	ForgetTitle, ConfirmTitle            uiRect
	Notice                               uiRect
}

func computeLayout(width, height int32, dpi uint32) layout {
	scale := 1.0
	if dpi > 0 {
		scale = float64(dpi) / 96.0
	}
	s := func(v int32) int32 { return int32(float64(v)*scale + 0.5) }
	sr := func(x, y, w, h int32) uiRect {
		return uiRect{Left: s(x), Top: s(y), Right: s(x + w), Bottom: s(y + h)}
	}
	l := layout{Scale: scale, Width: width, Height: height}
	l.Title = sr(12, 9, 110, 24)
	l.Pill = sr(128, 11, 78, 20)
	l.Gear = sr(284, 9, 24, 24)

	l.PairCard = sr(12, 40, 296, 86)
	l.CodeRect = sr(16, 43, 288, 46)
	l.CopyCode = sr(16, 96, 142, 24)
	l.NewCode = sr(162, 96, 142, 24)

	l.DevicesLabel = sr(12, 128, 200, 22)
	l.ScrollUp = sr(262, 128, 22, 22)
	l.ScrollDown = sr(286, 128, 22, 22)
	l.ListCard = sr(12, 152, 296, 88)
	l.RowH = s(41)
	l.RowBoxH = s(39)
	l.RowArea = sr(16, 156, 288, 0)
	// Derive the row area from scaled row heights so rounding never drops a row.
	l.RowArea.Bottom = l.RowArea.Top + l.RowH*int32(visibleDeviceRows)
	l.ForgetW = s(56)
	l.ForgetH = s(24)
	l.RowInset = s(10)
	l.RowGap = s(8)
	l.RowTitleTop, l.RowTitleH = s(5), s(18)
	l.RowStatusTop, l.RowStatusH = s(24), s(14)
	l.EmptyLine = uiRect{
		Left: l.ListCard.Left + s(10), Top: l.ListCard.Top + (l.ListCard.height()-s(18))/2,
		Right: l.ListCard.Right - s(10), Bottom: l.ListCard.Top + (l.ListCard.height()-s(18))/2 + s(18),
	}

	l.Notice = sr(12, 242, 296, 14)

	l.SettingsCard = sr(12, 40, 296, 198)
	l.SettingsTitle = sr(22, 46, 150, 24)
	l.BackBtn = sr(246, 46, 58, 24)
	l.PauseRow = sr(20, 82, 280, 44)
	l.PauseSwitch = sr(248, 92, 44, 24)
	l.NotifyRow = sr(20, 134, 280, 44)
	l.NotifySwitch = sr(248, 144, 44, 24)
	l.SettingsDivider = uiRect{
		Left: s(20), Top: s(190), Right: s(300), Bottom: s(190) + s(1),
	}
	l.ForgetTitle = sr(20, 200, 196, 20)
	l.ForgetAllBtn = sr(238, 198, 66, 24)
	l.ConfirmTitle = sr(20, 200, 130, 20)
	l.ConfirmCancel = sr(154, 198, 62, 24)
	l.ConfirmForgetAll = sr(222, 198, 82, 24)
	return l
}

type hitKind int

const (
	hitNone hitKind = iota
	hitCopyCode
	hitNewCode
	hitGear
	hitBackButton
	hitScrollUp
	hitScrollDown
	hitForgetDevice
	hitSettingPause
	hitSettingNotify
	hitForgetAll
	hitConfirmForgetAll
	hitCancelForgetAll
)

type hitTarget struct {
	Kind  hitKind
	Index int
}

func (l layout) forgetRect(slot int) uiRect {
	rowTop := l.RowArea.Top + int32(slot)*l.RowH
	topPad := (l.RowH - l.ForgetH) / 2
	return uiRect{
		Left:   l.RowArea.Right - l.RowGap - l.ForgetW,
		Top:    rowTop + topPad,
		Right:  l.RowArea.Right - l.RowGap,
		Bottom: rowTop + topPad + l.ForgetH,
	}
}

func (l layout) rowBox(slot int) uiRect {
	top := l.RowArea.Top + int32(slot)*l.RowH
	return uiRect{Left: l.RowArea.Left, Top: top, Right: l.RowArea.Right, Bottom: top + l.RowBoxH}
}

func hitTest(l layout, x, y int32, devices []Device, scroll int, settingsOpen, confirmingForgetAll bool) hitTarget {
	if l.Gear.contains(x, y) {
		return hitTarget{Kind: hitGear}
	}
	if settingsOpen {
		if l.BackBtn.contains(x, y) {
			return hitTarget{Kind: hitBackButton}
		}
		if l.PauseRow.contains(x, y) {
			return hitTarget{Kind: hitSettingPause}
		}
		if l.NotifyRow.contains(x, y) {
			return hitTarget{Kind: hitSettingNotify}
		}
		if confirmingForgetAll {
			if l.ConfirmForgetAll.contains(x, y) {
				return hitTarget{Kind: hitConfirmForgetAll}
			}
			if l.ConfirmCancel.contains(x, y) {
				return hitTarget{Kind: hitCancelForgetAll}
			}
		} else if l.ForgetAllBtn.contains(x, y) {
			return hitTarget{Kind: hitForgetAll}
		}
		return hitTarget{}
	}
	if l.CopyCode.contains(x, y) {
		return hitTarget{Kind: hitCopyCode}
	}
	if l.NewCode.contains(x, y) {
		return hitTarget{Kind: hitNewCode}
	}
	if l.ScrollUp.contains(x, y) {
		return hitTarget{Kind: hitScrollUp}
	}
	if l.ScrollDown.contains(x, y) {
		return hitTarget{Kind: hitScrollDown}
	}
	if l.ListCard.contains(x, y) {
		for slot := 0; slot < visibleDeviceRows; slot++ {
			idx := scroll + slot
			if idx < 0 || idx >= len(devices) {
				break
			}
			if l.forgetRect(slot).contains(x, y) {
				return hitTarget{Kind: hitForgetDevice, Index: idx}
			}
		}
	}
	return hitTarget{}
}

// shouldHideOnBlur keeps the flyout alive while the gear/settings overlay or
// the inline forget-all confirm is open, so a stray focus change cannot drop
// the user's pending choice.
func shouldHideOnBlur(settingsOpen, confirmingForgetAll bool) bool {
	return !settingsOpen && !confirmingForgetAll
}

// toggleBlurGrace is how long a fresh focus loss counts as the tray click
// closing the flyout, so the same click cannot reopen it.
const toggleBlurGrace = 300 * time.Millisecond

// shouldSuppressToggle reports whether a tray click should only close the
// flyout because it lost focus to the taskbar moments ago.
func shouldSuppressToggle(blurAt, now time.Time) bool {
	if blurAt.IsZero() {
		return false
	}
	d := now.Sub(blurAt)
	return d >= 0 && d < toggleBlurGrace
}

// shouldDismissAfter reports whether an action should close the flyout. Copy and
// per-device forget dismiss; anything while settings or a confirm is open does not.
func shouldDismissAfter(kind hitKind, settingsOpen, confirmingForgetAll bool) bool {
	if settingsOpen || confirmingForgetAll {
		return false
	}
	switch kind {
	case hitCopyCode, hitForgetDevice:
		return true
	}
	return false
}

const WM_SETICON = 0x0080

type fontSet struct {
	title, bigAlt, label, code, body, bodyStrong, small, smallStrong, button, gear uintptr
}

func (fs *fontSet) handles() []*uintptr {
	return []*uintptr{&fs.title, &fs.bigAlt, &fs.label, &fs.code, &fs.body, &fs.bodyStrong, &fs.small, &fs.smallStrong, &fs.button, &fs.gear}
}

type pollResult struct {
	status   *Status
	err      error
	started  time.Time
	finished time.Time
}

type rotateResult struct {
	resp *RotateResponse
	err  error
}

type revokeResult struct {
	resp  *RevokeResponse
	err   error
	id    string
	title string
	all   bool
}

type pairingResult struct {
	enabled bool
	old     bool
	resp    *PairingResponse
	err     error
}

type trayApp struct {
	port      int
	dataDir   string
	statePath string
	client    *Client

	hwnd, hInst             uintptr
	iconSmall, iconBig      uintptr
	arrowCursor, handCursor uintptr
	dpi                     uint32
	fonts                   fontSet

	ui               uiState
	settingsOpen     bool
	confirmForgetAll bool

	pollInFlight    bool
	rotateInFlight  bool
	revokeInFlight  bool
	pairingInFlight bool
	pollCh          chan pollResult
	rotateCh        chan rotateResult
	revokeCh        chan revokeResult
	pairingCh       chan pairingResult

	minPollStart     time.Time
	unreachableSince time.Time

	knownDevices       map[string]struct{}
	devicesInitialized bool
	suppressNewNotify  bool

	trayAdded  bool
	currentTip string
	taskbarMsg uint32

	hover        hitTarget
	pressed      hitTarget
	mouseTracked bool
	visible      bool
	blurAt       time.Time

	exiting         bool
	windowDestroyed bool
	timerOn         bool
}

func runTray(port int, dataDir string) int {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	mutexName, _ := syscall.UTF16PtrFromString(trayMutexName)
	pSetLastError.Call(0)
	hMutex, _, callErr := pCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(mutexName)))
	if hMutex == 0 {
		return 1
	}
	if isErrno(callErr, ERROR_ALREADY_EXISTS) {
		pCloseHandle.Call(hMutex)
		return 0
	}
	defer pCloseHandle.Call(hMutex)

	enableDPIAwareness()
	app := &trayApp{
		port:         port,
		dataDir:      dataDir,
		statePath:    StatePath(dataDir),
		client:       NewClient(LoopbackBaseURL(port)),
		ui:           newUIState(),
		pollCh:       make(chan pollResult, 1),
		rotateCh:     make(chan rotateResult, 1),
		revokeCh:     make(chan revokeResult, 1),
		pairingCh:    make(chan pairingResult, 1),
		knownDevices: make(map[string]struct{}),
		taskbarMsg:   0,
		hover:        hitTarget{},
		pressed:      hitTarget{},
	}
	if err := app.create(); err != nil {
		app.cleanup()
		return 1
	}
	code := app.messageLoop()
	app.cleanup()
	return code
}

func isErrno(err error, want syscall.Errno) bool {
	if err == nil {
		return false
	}
	if e, ok := err.(syscall.Errno); ok {
		return e == want
	}
	return false
}

func enableDPIAwareness() {
	if pSetProcessDpiAwarenessContext.Find() == nil {
		// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 == (HANDLE)-4
		if r, _, _ := pSetProcessDpiAwarenessContext.Call(^uintptr(3)); r != 0 {
			return
		}
	}
	if pSetProcessDPIAware.Find() == nil {
		pSetProcessDPIAware.Call()
	}
}

func getSystemMetricsInt(index int) int {
	r, _, _ := pGetSystemMetrics.Call(uintptr(index))
	return int(int32(r))
}

func getDpiForWindow(hwnd uintptr) uint32 {
	if pGetDpiForWindow.Find() == nil {
		if r, _, _ := pGetDpiForWindow.Call(hwnd); r >= 72 && r <= 768 {
			return uint32(r)
		}
	}
	return 96
}

func (a *trayApp) scale() float64 {
	if a.dpi == 0 {
		return 1
	}
	return float64(a.dpi) / 96.0
}

func (a *trayApp) px(v int32) int32 {
	return int32(float64(v)*a.scale() + 0.5)
}

func (a *trayApp) layout() layout {
	return computeLayout(a.px(designWidth), a.px(designHeight), a.dpi)
}

func (a *trayApp) createFont(pxHeight int32, weight uint32, face string) uintptr {
	facePtr, _ := syscall.UTF16PtrFromString(face)
	h, _, _ := pCreateFontW.Call(
		uintptr(-int(pxHeight)),
		0, 0, 0,
		uintptr(weight),
		0, 0, 0,
		DEFAULT_CHARSET,
		0, 0,
		CLEARTYPE_QUALITY,
		0,
		uintptr(unsafe.Pointer(facePtr)),
	)
	return h
}

func (a *trayApp) deleteFonts() {
	for _, h := range a.fonts.handles() {
		if *h != 0 {
			pDeleteObject.Call(*h)
			*h = 0
		}
	}
}

func (a *trayApp) createFonts() {
	a.deleteFonts()
	px := func(v float64) int32 { return int32(v*a.scale() + 0.5) }
	a.fonts.title = a.createFont(px(15), FW_SEMIBOLD, "Segoe UI")
	a.fonts.bigAlt = a.createFont(px(17), FW_SEMIBOLD, "Segoe UI")
	a.fonts.label = a.createFont(px(10), FW_SEMIBOLD, "Segoe UI")
	a.fonts.code = a.createFont(px(38), FW_BOLD, "Consolas")
	a.fonts.body = a.createFont(px(12), FW_NORMAL, "Segoe UI")
	a.fonts.bodyStrong = a.createFont(px(12), FW_SEMIBOLD, "Segoe UI")
	a.fonts.small = a.createFont(px(10), FW_NORMAL, "Segoe UI")
	a.fonts.smallStrong = a.createFont(px(10), FW_SEMIBOLD, "Segoe UI")
	a.fonts.button = a.createFont(px(11), FW_SEMIBOLD, "Segoe UI")
	a.fonts.gear = a.createFont(px(13), FW_NORMAL, "Segoe UI Symbol")
}

func (a *trayApp) create() error {
	inst, _, _ := pGetModuleHandleW.Call(0)
	a.hInst = inst

	msgName, _ := syscall.UTF16PtrFromString("TaskbarCreated")
	taskbarMsg, _, _ := pRegisterWindowMessageW.Call(uintptr(unsafe.Pointer(msgName)))
	a.taskbarMsg = uint32(taskbarMsg)

	smallSize := getSystemMetricsInt(SM_CXSMICON)
	if smallSize < 16 {
		smallSize = 16
	}
	if smallSize > 64 {
		smallSize = 64
	}
	bigSize := getSystemMetricsInt(SM_CXICON)
	if bigSize < 32 {
		bigSize = 32
	}
	if bigSize > 64 {
		bigSize = 64
	}
	a.iconSmall = makeAppIcon(smallSize)
	a.iconBig = makeAppIcon(bigSize)
	if a.iconSmall == 0 || a.iconBig == 0 {
		return errors.New("could not create tray icon")
	}
	a.arrowCursor, _, _ = pLoadCursorW.Call(0, IDC_ARROW)
	a.handCursor, _, _ = pLoadCursorW.Call(0, IDC_HAND)

	className, _ := syscall.UTF16PtrFromString(windowClassName)
	title, _ := syscall.UTF16PtrFromString(appWindowTitle)
	wc := wndClassExW{
		CbSize:     uint32(unsafe.Sizeof(wndClassExW{})),
		Style:      0x0001 | 0x0002, // CS_VREDRAW | CS_HREDRAW
		WndProc:    wndProcCB,
		Instance:   a.hInst,
		Icon:       a.iconBig,
		Cursor:     a.arrowCursor,
		Background: 0,
		ClassName:  className,
		IconSm:     a.iconSmall,
	}
	atom, _, regErr := pRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
	if atom == 0 && !isErrno(regErr, 1410) {
		return errors.New("could not register window class")
	}
	style := uintptr(WS_POPUP)
	hwnd, _, _ := pCreateWindowExW.Call(
		WS_EX_TOOLWINDOW|WS_EX_TOPMOST,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(title)),
		style,
		0, 0, uintptr(designWidth), uintptr(designHeight),
		0, 0, a.hInst, 0,
	)
	if hwnd == 0 {
		return errors.New("could not create window")
	}
	a.hwnd = hwnd
	currentApp = a

	a.dpi = getDpiForWindow(hwnd)
	a.createFonts()
	a.positionWindow()

	pSendMessageW.Call(hwnd, WM_SETICON, ICON_BIG, a.iconBig)
	pSendMessageW.Call(hwnd, WM_SETICON, ICON_SMALL, a.iconSmall)

	if pDwmSetWindowAttribute.Find() == nil {
		dark := int32(1)
		r, _, _ := pDwmSetWindowAttribute.Call(hwnd, dwmwaUseImmersiveDarkMode, uintptr(unsafe.Pointer(&dark)), uintptr(unsafe.Sizeof(dark)))
		if r != 0 {
			pDwmSetWindowAttribute.Call(hwnd, dwmwaUseImmersiveDarkModeOld, uintptr(unsafe.Pointer(&dark)), uintptr(unsafe.Sizeof(dark)))
		}
	}

	a.currentTip = tooltipFor(a.ui.PairCode, !a.ui.PairingEnabled)
	a.addTray()
	if r, _, _ := pSetTimer.Call(a.hwnd, timerPollID, pollIntervalMs, 0); r != 0 {
		a.timerOn = true
	}
	a.startPoll()
	return nil
}

func (a *trayApp) positionWindow() {
	if a.hwnd == 0 {
		return
	}
	scale := a.scale()
	ww := int32(float64(designWidth)*scale + 0.5)
	wh := int32(float64(designHeight)*scale + 0.5)
	var work rect
	ok, _, _ := pSystemParametersInfoW.Call(SPI_GETWORKAREA, 0, uintptr(unsafe.Pointer(&work)), 0)
	if ok == 0 || work.Right <= work.Left || work.Bottom <= work.Top {
		work = rect{Left: 0, Top: 0, Right: int32(getSystemMetricsInt(0)), Bottom: int32(getSystemMetricsInt(1))}
	}
	// Sit just above the taskbar corner next to the tray, then clamp.
	margin := int32(float64(12)*scale + 0.5)
	x := work.Right - ww - margin
	y := work.Bottom - wh - margin
	if x < work.Left {
		x = work.Left
	}
	if x+ww > work.Right {
		x = work.Right - ww
	}
	if y < work.Top {
		y = work.Top
	}
	if y+wh > work.Bottom {
		y = work.Bottom - wh
	}
	pSetWindowPos.Call(a.hwnd, 0, uintptr(x), uintptr(y), uintptr(ww), uintptr(wh), SWP_NOZORDER)
}

func (a *trayApp) messageLoop() int {
	var m msgStruct
	for {
		r, _, _ := pGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) == -1 {
			return 1
		}
		if r == 0 {
			break
		}
		pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		pDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
	return 0
}

func (a *trayApp) cleanup() {
	if a.hwnd != 0 {
		a.removeTray()
		if a.timerOn {
			pKillTimer.Call(a.hwnd, timerPollID)
			a.timerOn = false
		}
		if !a.windowDestroyed {
			pDestroyWindow.Call(a.hwnd)
			a.windowDestroyed = true
		}
	}
	a.deleteFonts()
	if a.iconSmall != 0 {
		pDestroyIcon.Call(a.iconSmall)
		a.iconSmall = 0
	}
	if a.iconBig != 0 {
		pDestroyIcon.Call(a.iconBig)
		a.iconBig = 0
	}
	if currentApp == a {
		currentApp = nil
	}
	a.hwnd = 0
}

func defWindowProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	r, _, _ := pDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return r
}

func wndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	app := currentApp
	if app == nil || app.hwnd == 0 || hwnd != app.hwnd {
		return defWindowProc(hwnd, msg, wParam, lParam)
	}
	if app.taskbarMsg != 0 && msg == app.taskbarMsg {
		app.onTaskbarCreated()
		return 0
	}
	switch msg {
	case WM_PAINT:
		app.onPaint()
		return 0
	case WM_ERASEBKGND:
		return 1
	case WM_CLOSE:
		app.hideWindow()
		return 0
	case WM_KILLFOCUS:
		app.onKillFocus()
		return 0
	case WM_KEYDOWN:
		if app.onKeyDown(wParam) {
			return 0
		}
	case WM_DESTROY:
		app.onDestroy()
		return 0
	case WM_TIMER:
		if int(wParam) == timerPollID {
			app.onTimer()
		}
		return 0
	case wmAppPoll:
		app.onPollResult()
		return 0
	case wmAppRotate:
		app.onRotateResult()
		return 0
	case wmAppRevoke:
		app.onRevokeResult()
		return 0
	case wmAppPairing:
		app.onPairingResult()
		return 0
	case wmTrayIcon:
		app.onTray(lParam)
		return 0
	case WM_COMMAND:
		app.onCommand(int(wParam & 0xffff))
		return 0
	case WM_LBUTTONDOWN:
		app.onLButtonDown(lParam)
		return 0
	case WM_LBUTTONUP:
		app.onLButtonUp(lParam)
		return 0
	case WM_MOUSEMOVE:
		app.onMouseMove(lParam)
		return 0
	case WM_MOUSELEAVE:
		app.onMouseLeave()
		return 0
	case WM_MOUSEWHEEL:
		app.onMouseWheel(int16(uint16(wParam >> 16)))
		return 0
	case WM_CAPTURECHANGED:
		if app.pressed.Kind != hitNone {
			app.pressed = hitTarget{}
			app.invalidate()
		}
		return 0
	case WM_DPICHANGED:
		app.onDpiChanged(wParam)
		return 0
	case WM_SETCURSOR:
		if lParam&0xffff == HTCLIENT {
			if app.hover.Kind != hitNone {
				pSetCursor.Call(app.handCursor)
			} else {
				pSetCursor.Call(app.arrowCursor)
			}
			return 1
		}
	}
	return defWindowProc(hwnd, msg, wParam, lParam)
}

func (a *trayApp) invalidate() {
	if a.hwnd != 0 {
		pInvalidateRect.Call(a.hwnd, 0, 0)
	}
}

func (a *trayApp) hideWindow() {
	if a.hwnd != 0 {
		pShowWindow.Call(a.hwnd, SW_HIDE)
	}
	a.visible = false
	a.settingsOpen = false
	a.confirmForgetAll = false
	a.hover = hitTarget{}
	a.pressed = hitTarget{}
}

func (a *trayApp) showWindow() {
	if a.hwnd == 0 || a.exiting {
		return
	}
	a.positionWindow()
	pShowWindow.Call(a.hwnd, SW_SHOWNORMAL)
	pSetForegroundWindow.Call(a.hwnd)
	a.visible = true
}

// toggleWindow mirrors a tray click: show the flyout, or hide it when it is
// already up. The tray click itself blurs the flyout first, so a blur that just
// happened counts as this click closing the window instead of reopening it.
func (a *trayApp) toggleWindow() {
	if a.visible {
		a.hideWindow()
		return
	}
	a.showWindow()
}

func (a *trayApp) onKillFocus() {
	if !a.visible || !shouldHideOnBlur(a.settingsOpen, a.confirmForgetAll) {
		return
	}
	a.hideWindow()
	a.blurAt = time.Now()
}

func (a *trayApp) onKeyDown(wParam uintptr) bool {
	if wParam != VK_ESCAPE {
		return false
	}
	a.hideWindow()
	return true
}

func (a *trayApp) exitApp() {
	if a.exiting {
		return
	}
	a.exiting = true
	a.confirmForgetAll = false
	a.removeTray()
	if a.hwnd != 0 {
		pDestroyWindow.Call(a.hwnd)
	}
}

func (a *trayApp) onDestroy() {
	a.windowDestroyed = true
	a.timerOn = false
	a.removeTray()
	pPostQuitMessage.Call(0)
}

func (a *trayApp) onDpiChanged(wParam uintptr) {
	newDPI := uint32(wParam & 0xffff)
	if newDPI >= 72 && newDPI <= 768 {
		a.dpi = newDPI
		a.createFonts()
	}
	a.positionWindow()
	a.invalidate()
}

func (a *trayApp) onTaskbarCreated() {
	a.trayAdded = false
	a.addTray()
	a.invalidate()
}

func (a *trayApp) onTray(lParam uintptr) {
	ev := uint32(lParam & 0xffff)
	switch ev {
	case WM_LBUTTONUP, WM_LBUTTONDBLCLK:
		if shouldSuppressToggle(a.blurAt, time.Now()) {
			a.blurAt = time.Time{}
			return
		}
		a.toggleWindow()
	case WM_RBUTTONUP, WM_CONTEXTMENU:
		a.showTrayMenu()
	}
}

func (a *trayApp) showTrayMenu() {
	if a.hwnd == 0 || a.exiting {
		return
	}
	var pt point
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	menu, _, _ := pCreatePopupMenu.Call()
	if menu == 0 {
		return
	}
	defer pDestroyMenu.Call(menu)
	a.appendMenu(menu, MF_STRING, menuOpen, "Open")
	copyFlags := uintptr(MF_STRING)
	if !canCopyCode(&a.ui) {
		copyFlags |= MF_GRAYED
	}
	a.appendMenu(menu, copyFlags, menuCopyCode, "Copy pair code")
	newFlags := uintptr(MF_STRING)
	if !canNewCode(&a.ui) {
		newFlags |= MF_GRAYED
	}
	a.appendMenu(menu, newFlags, menuNewCode, "New pair code")
	pauseLabel := "Pause pairings"
	if !a.ui.PairingEnabled {
		pauseLabel = "Resume pairings"
	}
	a.appendMenu(menu, MF_STRING, menuTogglePause, pauseLabel)
	a.appendMenu(menu, MF_STRING, menuOpenPanel, "Open panel")
	a.appendMenu(menu, MF_SEPARATOR, 0, "")
	a.appendMenu(menu, MF_STRING, menuExit, "Exit")
	pSetForegroundWindow.Call(a.hwnd)
	cmd, _, _ := pTrackPopupMenu.Call(menu, TPM_RIGHTBUTTON|TPM_RETURNCMD, uintptr(pt.X), uintptr(pt.Y), 0, a.hwnd, 0)
	pPostMessageW.Call(a.hwnd, WM_NULL, 0, 0)
	if cmd != 0 {
		a.onCommand(int(cmd))
	}
}

func (a *trayApp) appendMenu(menu, flags, id uintptr, label string) {
	if label == "" {
		pAppendMenuW.Call(menu, flags, id, 0)
		return
	}
	ptr, _ := syscall.UTF16PtrFromString(label)
	pAppendMenuW.Call(menu, flags, id, uintptr(unsafe.Pointer(ptr)))
}

func (a *trayApp) onCommand(cmd int) {
	switch cmd {
	case menuOpen:
		a.showWindow()
	case menuCopyCode:
		a.copyCode()
	case menuNewCode:
		a.showWindow()
		a.startRotate()
	case menuTogglePause:
		a.togglePause()
	case menuOpenPanel:
		a.openPanel()
	case menuExit:
		a.exitApp()
	}
}

func mouseXY(lParam uintptr) (int32, int32) {
	x := int32(int16(uint16(lParam & 0xffff)))
	y := int32(int16(uint16((lParam >> 16) & 0xffff)))
	return x, y
}

func (a *trayApp) currentHit(x, y int32) hitTarget {
	return hitTest(a.layout(), x, y, a.ui.Devices, a.ui.Scroll, a.settingsOpen, a.confirmForgetAll)
}

func (a *trayApp) targetEnabled(t hitTarget) bool {
	switch t.Kind {
	case hitCopyCode:
		return canCopyCode(&a.ui)
	case hitNewCode:
		return canNewCode(&a.ui) && !a.rotateInFlight
	case hitSettingPause:
		return !a.pairingInFlight
	case hitSettingNotify:
		return true
	case hitForgetAll:
		return canForgetAll(a.ui.Devices) && !a.revokeInFlight
	case hitConfirmForgetAll:
		return !a.revokeInFlight
	case hitCancelForgetAll:
		return true
	case hitForgetDevice:
		if t.Index < 0 || t.Index >= len(a.ui.Devices) {
			return false
		}
		// Kept clickable without a revoke id so the click can explain the gap
		// inline instead of looking like a dead button.
		return !a.revokeInFlight
	case hitScrollUp:
		return canScrollUp(a.ui.Scroll)
	case hitScrollDown:
		return canScrollDown(a.ui.Scroll, len(a.ui.Devices))
	default:
		return true
	}
}

func (a *trayApp) onMouseMove(lParam uintptr) {
	x, y := mouseXY(lParam)
	h := a.currentHit(x, y)
	if h != a.hover {
		a.hover = h
		a.invalidate()
	}
	if !a.mouseTracked && a.hwnd != 0 {
		tme := trackMouseEvent{
			CbSize:    uint32(unsafe.Sizeof(trackMouseEvent{})),
			DwFlags:   TME_LEAVE,
			HwndTrack: a.hwnd,
		}
		if r, _, _ := pTrackMouseEvent.Call(uintptr(unsafe.Pointer(&tme))); r != 0 {
			a.mouseTracked = true
		}
	}
}

func (a *trayApp) onMouseLeave() {
	a.mouseTracked = false
	if a.hover.Kind != hitNone {
		a.hover = hitTarget{}
		a.invalidate()
	}
}

func (a *trayApp) onLButtonDown(lParam uintptr) {
	x, y := mouseXY(lParam)
	target := a.currentHit(x, y)
	if target.Kind == hitNone || !a.targetEnabled(target) {
		return
	}
	a.pressed = target
	a.hover = target
	if a.hwnd != 0 {
		pSetCapture.Call(a.hwnd)
	}
	a.invalidate()
}

func (a *trayApp) onLButtonUp(lParam uintptr) {
	pressed := a.pressed
	if pressed.Kind == hitNone {
		return
	}
	a.pressed = hitTarget{}
	x, y := mouseXY(lParam)
	target := a.currentHit(x, y)
	pReleaseCapture.Call()
	if target == pressed && a.targetEnabled(target) {
		a.activate(target)
	}
	a.hover = target
	a.invalidate()
}

func (a *trayApp) onMouseWheel(delta int16) {
	if delta == 0 || a.settingsOpen {
		return
	}
	before := a.ui.Scroll
	if delta > 0 {
		a.ui.Scroll--
	} else {
		a.ui.Scroll++
	}
	a.ui.reconcileScroll()
	if a.ui.Scroll != before {
		a.invalidate()
	}
}

func (a *trayApp) activate(t hitTarget) {
	switch t.Kind {
	case hitCopyCode:
		a.copyCode()
	case hitNewCode:
		a.startRotate()
	case hitBackButton:
		a.settingsOpen = false
		a.confirmForgetAll = false
		a.hover = hitTarget{}
		a.invalidate()
	case hitGear:
		a.settingsOpen = !a.settingsOpen
		a.confirmForgetAll = false
		a.hover = hitTarget{}
		a.invalidate()
	case hitScrollUp:
		a.ui.Scroll--
		a.ui.reconcileScroll()
		a.invalidate()
	case hitScrollDown:
		a.ui.Scroll++
		a.ui.reconcileScroll()
		a.invalidate()
	case hitForgetDevice:
		if t.Index >= 0 && t.Index < len(a.ui.Devices) {
			a.startRevokeDevice(a.ui.Devices[t.Index])
		}
	case hitSettingPause:
		a.togglePause()
	case hitSettingNotify:
		a.ui.NotifyNewDevices = !a.ui.NotifyNewDevices
		if a.ui.NotifyNewDevices {
			a.ui.setActionNotice("Device notifications on.", noticeSuccess)
		} else {
			a.ui.setActionNotice("Device notifications off.", noticeInfo)
		}
		a.invalidate()
	case hitForgetAll:
		a.confirmForgetAll = true
		a.invalidate()
	case hitCancelForgetAll:
		a.confirmForgetAll = false
		a.invalidate()
	case hitConfirmForgetAll:
		a.confirmForgetAll = false
		a.startRevokeAll()
	}
	// Copy and per-device forget dismiss the flyout once the click is done.
	if shouldDismissAfter(t.Kind, a.settingsOpen, a.confirmForgetAll) {
		a.hideWindow()
	}
}

func (a *trayApp) startPoll() {
	if a.pollInFlight || a.exiting || a.hwnd == 0 {
		return
	}
	a.pollInFlight = true
	statePath := a.statePath
	client := a.client
	hwnd := a.hwnd
	started := time.Now()
	go func() {
		res := pollResult{started: started}
		st, err := LoadState(statePath)
		if err == nil {
			sr, e := client.Status(st.Owner)
			if e == nil {
				res.status = sr.Status
			} else {
				res.err = e
			}
		} else {
			res.err = err
		}
		res.finished = time.Now()
		select {
		case a.pollCh <- res:
		default:
		}
		pPostMessageW.Call(hwnd, wmAppPoll, 0, 0)
	}()
}

func (a *trayApp) onTimer() {
	if a.exiting {
		return
	}
	if unreachableExpired(a.unreachableSince, time.Now(), unreachableExitAfter) {
		a.exitApp()
		return
	}
	a.startPoll()
}

func (a *trayApp) onPollResult() {
	if !a.pollInFlight {
		return
	}
	res := <-a.pollCh
	a.pollInFlight = false
	if a.exiting {
		return
	}
	if res.started.Before(a.minPollStart) {
		a.startPoll()
		return
	}
	if res.err != nil {
		if errors.Is(res.err, ErrUnreachable) {
			if a.unreachableSince.IsZero() {
				a.unreachableSince = res.started
			}
			if unreachableExpired(a.unreachableSince, res.finished, unreachableExitAfter) {
				a.exitApp()
				return
			}
			a.ui.setPollFailure("Loopback unreachable — retrying…")
			a.updateTooltip()
			a.invalidate()
			return
		}
		a.unreachableSince = time.Time{}
		var se *StateError
		if errors.As(res.err, &se) {
			a.ui.setPollFailure("State: " + se.Error())
		} else {
			a.ui.setPollFailure("Server: " + res.err.Error())
		}
		a.updateTooltip()
		a.invalidate()
		return
	}
	a.unreachableSince = time.Time{}
	a.ui.applyStatus(res.status)
	a.handleNewPairings(res.status.Devices)
	a.updateTooltip()
	a.invalidate()
}

func (a *trayApp) handleNewPairings(devices []Device) {
	if !a.devicesInitialized || a.suppressNewNotify {
		a.knownDevices = deviceIDSet(devices)
		a.devicesInitialized = true
		a.suppressNewNotify = false
		return
	}
	fresh := diffNewDevices(a.knownDevices, devices)
	a.knownDevices = deviceIDSet(devices)
	if !a.ui.NotifyNewDevices {
		return
	}
	for _, d := range fresh {
		a.showBalloon("New device paired", deviceTitle(d)+" is now paired with oc-phone-link.")
	}
}

func (a *trayApp) updateTooltip() {
	tip := tooltipFor(a.ui.PairCode, !a.ui.PairingEnabled)
	if tip == a.currentTip {
		return
	}
	a.currentTip = tip
	if a.trayAdded {
		a.modifyTrayTip(tip)
	}
}

func (a *trayApp) startRotate() {
	if a.rotateInFlight || !canNewCode(&a.ui) || a.exiting {
		return
	}
	a.rotateInFlight = true
	a.minPollStart = time.Now()
	a.ui.setActionNotice("Requesting a new pair code…", noticeInfo)
	a.invalidate()
	statePath := a.statePath
	client := a.client
	hwnd := a.hwnd
	go func() {
		res := rotateResult{}
		st, err := LoadState(statePath)
		if err == nil {
			res.resp, res.err = client.Rotate(st.Owner)
		} else {
			res.err = err
		}
		select {
		case a.rotateCh <- res:
		default:
		}
		pPostMessageW.Call(hwnd, wmAppRotate, 0, 0)
	}()
}

func (a *trayApp) onRotateResult() {
	if !a.rotateInFlight {
		return
	}
	res := <-a.rotateCh
	a.rotateInFlight = false
	if a.exiting {
		return
	}
	if res.err != nil {
		a.ui.setActionNotice("New code failed: "+res.err.Error(), noticeError)
		a.invalidate()
		return
	}
	a.ui.PairCode = res.resp.PairCode
	a.ui.setActionNotice("New pair code ready.", noticeSuccess)
	a.updateTooltip()
	a.invalidate()
	a.startPoll()
}

func (a *trayApp) startRevokeDevice(d Device) {
	if a.revokeInFlight || a.exiting {
		return
	}
	field, value, ok := d.RevokeValue()
	if !ok {
		a.ui.setActionNotice("This server did not provide a device key.", noticeError)
		a.invalidate()
		return
	}
	id := deviceID(d)
	title := deviceTitle(d)
	a.revokeInFlight = true
	a.minPollStart = time.Now()
	a.ui.setActionNotice("Forgetting "+title+"…", noticeInfo)
	a.invalidate()
	statePath := a.statePath
	client := a.client
	hwnd := a.hwnd
	go func() {
		res := revokeResult{id: id, title: title}
		st, err := LoadState(statePath)
		if err == nil {
			res.resp, res.err = client.Revoke(st.Owner, field, value)
		} else {
			res.err = err
		}
		select {
		case a.revokeCh <- res:
		default:
		}
		pPostMessageW.Call(hwnd, wmAppRevoke, 0, 0)
	}()
}

func (a *trayApp) startRevokeAll() {
	if a.revokeInFlight || a.exiting {
		return
	}
	a.confirmForgetAll = false
	a.revokeInFlight = true
	a.minPollStart = time.Now()
	a.ui.setActionNotice("Forgetting all devices…", noticeInfo)
	a.invalidate()
	statePath := a.statePath
	client := a.client
	hwnd := a.hwnd
	go func() {
		res := revokeResult{all: true}
		st, err := LoadState(statePath)
		if err == nil {
			res.resp, res.err = client.RevokeAll(st.Owner)
		} else {
			res.err = err
		}
		select {
		case a.revokeCh <- res:
		default:
		}
		pPostMessageW.Call(hwnd, wmAppRevoke, 0, 0)
	}()
}

func (a *trayApp) onRevokeResult() {
	if !a.revokeInFlight {
		return
	}
	res := <-a.revokeCh
	a.revokeInFlight = false
	if a.exiting {
		return
	}
	if res.err != nil {
		if res.all {
			a.ui.setActionNotice("Forget all failed: "+res.err.Error(), noticeError)
		} else {
			a.ui.setActionNotice("Forget failed: "+res.err.Error(), noticeError)
		}
		a.invalidate()
		return
	}
	if res.all {
		a.ui.Devices = []Device{}
		a.ui.reconcileScroll()
		a.confirmForgetAll = false
		a.ui.setActionNotice("All devices forgotten.", noticeSuccess)
		a.knownDevices = make(map[string]struct{})
		a.devicesInitialized = true
		a.suppressNewNotify = true
	} else {
		removed := false
		next := make([]Device, 0, len(a.ui.Devices))
		for _, d := range a.ui.Devices {
			if !removed && deviceID(d) == res.id {
				removed = true
				continue
			}
			next = append(next, d)
		}
		a.ui.Devices = next
		a.ui.reconcileScroll()
		delete(a.knownDevices, res.id)
		a.ui.setActionNotice("Forgot "+res.title+".", noticeSuccess)
	}
	a.invalidate()
	a.startPoll()
}

func (a *trayApp) togglePause() {
	if a.pairingInFlight || a.exiting {
		return
	}
	a.startSetPairing(!a.ui.PairingEnabled)
}

func (a *trayApp) startSetPairing(enabled bool) {
	if a.pairingInFlight || a.exiting {
		return
	}
	old := a.ui.PairingEnabled
	a.pairingInFlight = true
	a.confirmForgetAll = false
	a.ui.PairingEnabled = enabled
	if enabled {
		a.ui.setActionNotice("Resuming new pairings…", noticeInfo)
	} else {
		a.ui.setActionNotice("Pausing new pairings…", noticeInfo)
	}
	a.updateTooltip()
	a.invalidate()
	a.minPollStart = time.Now()
	statePath := a.statePath
	client := a.client
	hwnd := a.hwnd
	go func() {
		res := pairingResult{enabled: enabled, old: old}
		st, err := LoadState(statePath)
		if err == nil {
			res.resp, res.err = client.SetPairing(st.Owner, enabled)
		} else {
			res.err = err
		}
		select {
		case a.pairingCh <- res:
		default:
		}
		pPostMessageW.Call(hwnd, wmAppPairing, 0, 0)
	}()
}

func (a *trayApp) onPairingResult() {
	if !a.pairingInFlight {
		return
	}
	res := <-a.pairingCh
	a.pairingInFlight = false
	if a.exiting {
		return
	}
	if res.err != nil {
		a.ui.PairingEnabled = res.old
		a.ui.setActionNotice("Could not update pairing: "+res.err.Error(), noticeError)
	} else {
		value := res.enabled
		if res.resp != nil {
			value = res.resp.EnabledValue(res.enabled)
		}
		a.ui.PairingEnabled = value
		if value {
			a.ui.setActionNotice("New pairings resumed.", noticeSuccess)
		} else {
			a.ui.setActionNotice("New pairings paused.", noticeSuccess)
		}
	}
	a.updateTooltip()
	a.invalidate()
	a.startPoll()
}

func (a *trayApp) copyCode() {
	if !a.ui.PairingEnabled {
		a.ui.setActionNotice("Pairing is paused.", noticeInfo)
		a.invalidate()
		return
	}
	if !isPairCode(a.ui.PairCode) {
		a.ui.setActionNotice("No pair code available yet.", noticeError)
		a.invalidate()
		return
	}
	if err := copyTextToClipboard(a.hwnd, a.ui.PairCode); err != nil {
		a.ui.setActionNotice("Copy failed: clipboard is busy.", noticeError)
	} else {
		a.ui.setActionNotice("Pair code copied.", noticeSuccess)
	}
	a.invalidate()
}

func (a *trayApp) openPanel() {
	st, err := LoadState(a.statePath)
	if err != nil {
		a.ui.setActionNotice("Panel link unavailable. Check state.json.", noticeError)
		a.invalidate()
		return
	}
	target, ok := panelURL(a.port, st.Owner)
	if !ok {
		a.ui.setActionNotice("Panel link unavailable. Check state.json.", noticeError)
		a.invalidate()
		return
	}
	if err := openURL(a.hwnd, target); err != nil {
		a.ui.setActionNotice("Could not open browser.", noticeError)
	} else {
		a.ui.setActionNotice("Opened panel in your browser.", noticeInfo)
	}
	a.invalidate()
}

func setWide(buf []uint16, s string) {
	for i := range buf {
		buf[i] = 0
	}
	u, err := syscall.UTF16FromString(s)
	if err != nil || len(buf) == 0 {
		return
	}
	n := len(u)
	if n > len(buf) {
		n = len(buf)
	}
	copy(buf[:n], u[:n])
	buf[len(buf)-1] = 0
}

func (a *trayApp) trayNID(flags uint32, tip string) notifyIconDataW {
	nid := notifyIconDataW{
		CbSize:           uint32(unsafe.Sizeof(notifyIconDataW{})),
		Hwnd:             a.hwnd,
		UID:              trayIconID,
		UFlags:           flags,
		UCallbackMessage: wmTrayIcon,
		HIcon:            a.iconSmall,
	}
	if flags&NIF_TIP != 0 {
		setWide(nid.SzTip[:], tip)
	}
	return nid
}

func (a *trayApp) addTray() {
	if a.hwnd == 0 || a.iconSmall == 0 {
		return
	}
	nid := a.trayNID(NIF_MESSAGE|NIF_ICON|NIF_TIP, a.currentTip)
	r, _, _ := pShellNotifyIconW.Call(NIM_ADD, uintptr(unsafe.Pointer(&nid)))
	if r == 0 {
		r, _, _ = pShellNotifyIconW.Call(NIM_ADD, uintptr(unsafe.Pointer(&nid)))
	}
	a.trayAdded = r != 0
}

func (a *trayApp) removeTray() {
	if !a.trayAdded || a.hwnd == 0 {
		a.trayAdded = false
		return
	}
	nid := notifyIconDataW{
		CbSize: uint32(unsafe.Sizeof(notifyIconDataW{})),
		Hwnd:   a.hwnd,
		UID:    trayIconID,
	}
	pShellNotifyIconW.Call(NIM_DELETE, uintptr(unsafe.Pointer(&nid)))
	a.trayAdded = false
}

func (a *trayApp) modifyTrayTip(tip string) {
	if !a.trayAdded || a.hwnd == 0 {
		return
	}
	nid := a.trayNID(NIF_TIP, tip)
	r, _, _ := pShellNotifyIconW.Call(NIM_MODIFY, uintptr(unsafe.Pointer(&nid)))
	if r == 0 {
		a.trayAdded = false
		a.addTray()
	}
}

func (a *trayApp) showBalloon(title, info string) {
	if !a.trayAdded || a.hwnd == 0 {
		return
	}
	nid := notifyIconDataW{
		CbSize:      uint32(unsafe.Sizeof(notifyIconDataW{})),
		Hwnd:        a.hwnd,
		UID:         trayIconID,
		UFlags:      NIF_INFO,
		DwInfoFlags: NIIF_INFO | NIIF_NOSOUND | NIIF_RESPECT_QUIET_TIME,
	}
	setWide(nid.SzInfoTitle[:], title)
	setWide(nid.SzInfo[:], info)
	pShellNotifyIconW.Call(NIM_MODIFY, uintptr(unsafe.Pointer(&nid)))
}

func openURL(hwnd uintptr, url string) error {
	verb, _ := syscall.UTF16PtrFromString("open")
	target, err := syscall.UTF16PtrFromString(url)
	if err != nil {
		return err
	}
	r, _, _ := pShellExecuteW.Call(hwnd, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(target)), 0, 0, SW_SHOWNORMAL)
	if r <= 32 {
		return fmt.Errorf("shell execute failed (%d)", r)
	}
	return nil
}

var pRtlMoveMemory = kernel32.NewProc("RtlMoveMemory")

func copyTextToClipboard(hwnd uintptr, text string) error {
	u, err := syscall.UTF16FromString(text)
	if err != nil || len(u) == 0 {
		return errors.New("text not encodable")
	}
	for attempt := 0; attempt < 15; attempt++ {
		if r, _, _ := pOpenClipboard.Call(hwnd); r != 0 {
			pEmptyClipboard.Call()
			hMem, _, _ := pGlobalAlloc.Call(GMEM_MOVEABLE, uintptr(len(u)*2))
			if hMem == 0 {
				pCloseClipboard.Call()
				return errors.New("clipboard memory")
			}
			ptr, _, _ := pGlobalLock.Call(hMem)
			if ptr == 0 {
				pGlobalFree.Call(hMem)
				pCloseClipboard.Call()
				return errors.New("clipboard lock")
			}
			pRtlMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&u[0])), uintptr(len(u)*2))
			pGlobalUnlock.Call(hMem)
			if r, _, _ := pSetClipboardData.Call(CF_UNICODETEXT, hMem); r == 0 {
				pGlobalFree.Call(hMem)
				pCloseClipboard.Call()
				return errors.New("clipboard rejected data")
			}
			pCloseClipboard.Call()
			return nil
		}
		time.Sleep(20 * time.Millisecond)
	}
	return errors.New("clipboard busy")
}

func fillSolid(hdc uintptr, r uiRect, color uint32) {
	if r.Right <= r.Left || r.Bottom <= r.Top {
		return
	}
	brush, _, _ := pCreateSolidBrush.Call(uintptr(color))
	if brush == 0 {
		return
	}
	rc := rect{Left: r.Left, Top: r.Top, Right: r.Right, Bottom: r.Bottom}
	pFillRect.Call(hdc, uintptr(unsafe.Pointer(&rc)), brush)
	pDeleteObject.Call(brush)
}

func roundRectFill(hdc uintptr, r uiRect, radius int32, fill, border uint32, borderWidth int32) {
	if r.Right <= r.Left || r.Bottom <= r.Top {
		return
	}
	brush, _, _ := pCreateSolidBrush.Call(uintptr(fill))
	if brush == 0 {
		return
	}
	var pen uintptr
	createdPen := false
	if borderWidth > 0 && border != 0 {
		p, _, _ := pCreatePen.Call(PS_SOLID, uintptr(borderWidth), uintptr(border))
		pen = p
		createdPen = p != 0
	}
	if pen == 0 {
		pen, _, _ = pGetStockObject.Call(NULL_PEN)
	}
	oldBrush, _, _ := pSelectObject.Call(hdc, brush)
	oldPen, _, _ := pSelectObject.Call(hdc, pen)
	pRoundRect.Call(
		hdc,
		uintptr(r.Left), uintptr(r.Top), uintptr(r.Right), uintptr(r.Bottom),
		uintptr(radius*2), uintptr(radius*2),
	)
	pSelectObject.Call(hdc, oldBrush)
	pSelectObject.Call(hdc, oldPen)
	if createdPen {
		pDeleteObject.Call(pen)
	}
	pDeleteObject.Call(brush)
}

func drawText(hdc uintptr, text string, font uintptr, r uiRect, color uint32, flags uint32) {
	if text == "" || r.Right <= r.Left || r.Bottom <= r.Top {
		return
	}
	u, err := syscall.UTF16FromString(text)
	if err != nil || len(u) <= 1 {
		return
	}
	old, _, _ := pSelectObject.Call(hdc, font)
	pSetBkMode.Call(hdc, TRANSPARENT)
	pSetTextColor.Call(hdc, uintptr(color))
	rc := rect{Left: r.Left, Top: r.Top, Right: r.Right, Bottom: r.Bottom}
	pDrawTextW.Call(hdc, uintptr(unsafe.Pointer(&u[0])), uintptr(len(u)-1), uintptr(unsafe.Pointer(&rc)), uintptr(flags))
	pSelectObject.Call(hdc, old)
}

type buttonStyle int

const (
	btnPrimary buttonStyle = iota
	btnSecondary
	btnDanger
)

func (a *trayApp) drawButton(hdc uintptr, r uiRect, label string, font uintptr, target hitTarget, enabled bool, style buttonStyle, radius int32) {
	bg, border, text := colButtonBg, colButtonBorder, colText
	hovered := enabled && a.hover == target
	pressed := hovered && a.pressed == target
	if !enabled {
		bg, border, text = colorRef(0x18, 0x24, 0x2E), colCardBorder, colDim
	} else {
		switch style {
		case btnPrimary:
			bg, border, text = colAccent, 0, colOnAccent
			if hovered {
				bg = colAccentHover
			}
			if pressed {
				bg = colAccentPressed
			}
		case btnDanger:
			bg, border, text = colDangerBg, colDangerBorder, colRedSoft
			if hovered {
				bg, border = colDangerBgHover, colDangerBorderHover
			}
		default:
			bg, border, text = colButtonBg, colButtonBorder, colText
			if hovered {
				bg, border = colButtonHover, colButtonBorderHover
			}
			if pressed {
				bg = colButtonPressed
			}
		}
	}
	if border != 0 {
		roundRectFill(hdc, r, radius, bg, border, 1)
	} else {
		roundRectFill(hdc, r, radius, bg, 0, 0)
	}
	drawText(hdc, label, font, r, text, DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
}

func (a *trayApp) drawSwitch(hdc uintptr, r uiRect, on, enabled, hovered bool) {
	track := colSwitchOff
	if on {
		track = colAccent
		if hovered && enabled {
			track = colAccentHover
		}
	} else if hovered && enabled {
		track = colButtonBorderHover
	}
	if !enabled {
		track = colorRef(0x24, 0x30, 0x3B)
	}
	radius := r.height() / 2
	roundRectFill(hdc, r, radius, track, 0, 0)
	knobD := r.height() - 4
	if knobD < 8 {
		knobD = 8
	}
	knobX := r.Left + 2
	if on {
		knobX = r.Right - 2 - knobD
	}
	knob := uiRect{Left: knobX, Top: r.Top + 2, Right: knobX + knobD, Bottom: r.Top + 2 + knobD}
	knobColor := colSwitchKnob
	if !enabled {
		knobColor = colMuted
	}
	roundRectFill(hdc, knob, knobD/2, knobColor, 0, 0)
}

func (a *trayApp) onPaint() {
	if a.hwnd == 0 {
		return
	}
	var ps paintStruct
	hdc, _, _ := pBeginPaint.Call(a.hwnd, uintptr(unsafe.Pointer(&ps)))
	if hdc == 0 {
		return
	}
	defer pEndPaint.Call(a.hwnd, uintptr(unsafe.Pointer(&ps)))
	var cr rect
	pGetClientRect.Call(a.hwnd, uintptr(unsafe.Pointer(&cr)))
	w, h := cr.Right-cr.Left, cr.Bottom-cr.Top
	if w <= 0 || h <= 0 {
		return
	}
	memDC, _, _ := pCreateCompatibleDC.Call(hdc)
	if memDC == 0 {
		return
	}
	bmp, _, _ := pCreateCompatibleBitmap.Call(hdc, uintptr(w), uintptr(h))
	if bmp == 0 {
		pDeleteDC.Call(memDC)
		return
	}
	oldBmp, _, _ := pSelectObject.Call(memDC, bmp)
	l := computeLayout(w, h, a.dpi)
	fillSolid(memDC, uiRect{Left: 0, Top: 0, Right: w, Bottom: h}, colBg)
	a.paintHeader(memDC, l)
	if a.settingsOpen {
		a.paintSettings(memDC, l)
	} else {
		a.paintPairCard(memDC, l)
		a.paintDevices(memDC, l)
	}
	a.paintNotice(memDC, l)
	pBitBlt.Call(hdc, 0, 0, uintptr(w), uintptr(h), memDC, 0, 0, SRCCOPY)
	pSelectObject.Call(memDC, oldBmp)
	pDeleteObject.Call(bmp)
	pDeleteDC.Call(memDC)
}

func (a *trayApp) paintHeader(hdc uintptr, l layout) {
	drawText(hdc, appWindowTitle, a.fonts.title, l.Title, colText, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)

	st := a.ui.connection()
	label := connectionLabel(st)
	pillBg, pillColor := colPillBgStarting, colMuted
	switch st {
	case connLive:
		pillBg, pillColor = colPillBgLive, colGreen
	case connOffline:
		pillBg, pillColor = colPillBgOffline, colRed
	}
	roundRectFill(hdc, l.Pill, l.Pill.height()/2, pillBg, 0, 0)
	dotD := a.px(6)
	dot := uiRect{
		Left:   l.Pill.Left + a.px(8),
		Top:    l.Pill.Top + (l.Pill.height()-dotD)/2,
		Right:  l.Pill.Left + a.px(8) + dotD,
		Bottom: l.Pill.Top + (l.Pill.height()-dotD)/2 + dotD,
	}
	roundRectFill(hdc, dot, dotD/2, pillColor, 0, 0)
	textRect := uiRect{Left: l.Pill.Left + a.px(19), Top: l.Pill.Top, Right: l.Pill.Right - a.px(6), Bottom: l.Pill.Bottom}
	drawText(hdc, label, a.fonts.smallStrong, textRect, pillColor, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)

	gearTarget := hitTarget{Kind: hitGear}
	gearHover := a.hover == gearTarget
	bg := colBg
	border := uint32(0)
	if gearHover || a.settingsOpen {
		bg = colButtonBg
		border = colButtonBorder
		if gearHover {
			bg = colButtonHover
			border = colButtonBorderHover
		}
	}
	roundRectFill(hdc, l.Gear, a.px(7), bg, border, 1)
	gearColor := colMuted
	if gearHover || a.settingsOpen {
		gearColor = colAccent
	}
	drawText(hdc, "⚙", a.fonts.gear, l.Gear, gearColor, DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
}

func (a *trayApp) paintPairCard(hdc uintptr, l layout) {
	roundRectFill(hdc, l.PairCard, a.px(10), colCard, colCardBorder, 1)
	if !a.ui.PairingEnabled {
		drawText(hdc, "Pairing paused", a.fonts.bigAlt, l.CodeRect, colMuted, DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
	} else {
		codeColor := colAccent
		if !isPairCode(a.ui.PairCode) {
			codeColor = colDim
		}
		drawText(hdc, displayPairCode(a.ui.PairCode), a.fonts.code, l.CodeRect, codeColor, DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
	}
	a.drawButton(hdc, l.CopyCode, "Copy code", a.fonts.button, hitTarget{Kind: hitCopyCode}, canCopyCode(&a.ui), btnPrimary, a.px(7))
	a.drawButton(hdc, l.NewCode, "New code", a.fonts.button, hitTarget{Kind: hitNewCode}, canNewCode(&a.ui) && !a.rotateInFlight, btnSecondary, a.px(7))
}

func (a *trayApp) drawArrow(hdc uintptr, r uiRect, glyph string, target hitTarget, enabled bool) {
	hovered := enabled && a.hover == target
	bg, border, text := colCard, colCardBorder, colDim
	if enabled {
		text = colAccent
	}
	if hovered {
		bg, border, text = colButtonHover, colButtonBorderHover, colText
	}
	roundRectFill(hdc, r, a.px(6), bg, border, 1)
	drawText(hdc, glyph, a.fonts.smallStrong, r, text, DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
}

func (a *trayApp) paintDevices(hdc uintptr, l layout) {
	drawText(hdc, fmt.Sprintf("DEVICES (%d)", len(a.ui.Devices)), a.fonts.label, l.DevicesLabel, colMuted, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
	if len(a.ui.Devices) > visibleDeviceRows {
		a.drawArrow(hdc, l.ScrollUp, "^", hitTarget{Kind: hitScrollUp}, canScrollUp(a.ui.Scroll))
		a.drawArrow(hdc, l.ScrollDown, "v", hitTarget{Kind: hitScrollDown}, canScrollDown(a.ui.Scroll, len(a.ui.Devices)))
	}

	roundRectFill(hdc, l.ListCard, a.px(10), colCard, colCardBorder, 1)
	if len(a.ui.Devices) == 0 {
		drawText(hdc, "No devices paired yet", a.fonts.small, l.EmptyLine, colMuted, DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
		return
	}
	now := time.Now()
	for slot := 0; slot < visibleDeviceRows; slot++ {
		idx := a.ui.Scroll + slot
		if idx < 0 || idx >= len(a.ui.Devices) {
			break
		}
		d := a.ui.Devices[idx]
		rowRect := l.rowBox(slot)
		forgetRect := l.forgetRect(slot)
		forgetTarget := hitTarget{Kind: hitForgetDevice, Index: idx}
		if a.hover == forgetTarget {
			roundRectFill(hdc, rowRect, a.px(8), colRowHover, 0, 0)
		}
		textLeft := rowRect.Left + l.RowInset
		textRight := forgetRect.Left - l.RowGap
		titleRect := uiRect{Left: textLeft, Top: rowRect.Top + l.RowTitleTop, Right: textRight, Bottom: rowRect.Top + l.RowTitleTop + l.RowTitleH}
		statusRect := uiRect{Left: textLeft, Top: rowRect.Top + l.RowStatusTop, Right: textRight, Bottom: rowRect.Top + l.RowStatusTop + l.RowStatusH}
		status, connected := relativeLastSeen(d.LastUsed, now)
		statusFont := a.fonts.small
		statusColor := colMuted
		if connected {
			statusFont = a.fonts.smallStrong
			statusColor = colGreen
		}
		drawText(hdc, deviceTitle(d), a.fonts.bodyStrong, titleRect, colText, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX|DT_END_ELLIPSIS)
		drawText(hdc, status, statusFont, statusRect, statusColor, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX|DT_END_ELLIPSIS)
		a.drawButton(hdc, forgetRect, "Forget", a.fonts.smallStrong, forgetTarget, !a.revokeInFlight, btnDanger, a.px(6))
	}
}

func (a *trayApp) paintSettings(hdc uintptr, l layout) {
	roundRectFill(hdc, l.SettingsCard, a.px(10), colCard, colCardBorder, 1)
	drawText(hdc, "Settings", a.fonts.title, l.SettingsTitle, colText, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
	a.drawButton(hdc, l.BackBtn, "Back", a.fonts.button, hitTarget{Kind: hitBackButton}, true, btnSecondary, a.px(7))

	pauseTarget := hitTarget{Kind: hitSettingPause}
	pauseHover := a.hover == pauseTarget
	if pauseHover {
		roundRectFill(hdc, l.PauseRow, a.px(8), colRowHover, 0, 0)
	}
	pLabel := uiRect{Left: l.PauseRow.Left + a.px(8), Top: l.PauseRow.Top + a.px(7), Right: l.PauseSwitch.Left - a.px(8), Bottom: l.PauseRow.Bottom - a.px(7)}
	drawText(hdc, "Pause new pairings", a.fonts.bodyStrong, pLabel, colText, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
	a.drawSwitch(hdc, l.PauseSwitch, !a.ui.PairingEnabled, !a.pairingInFlight, pauseHover)

	notifyTarget := hitTarget{Kind: hitSettingNotify}
	notifyHover := a.hover == notifyTarget
	if notifyHover {
		roundRectFill(hdc, l.NotifyRow, a.px(8), colRowHover, 0, 0)
	}
	nLabel := uiRect{Left: l.NotifyRow.Left + a.px(8), Top: l.NotifyRow.Top + a.px(7), Right: l.NotifySwitch.Left - a.px(8), Bottom: l.NotifyRow.Bottom - a.px(7)}
	drawText(hdc, "Notify on new pairing", a.fonts.bodyStrong, nLabel, colText, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
	a.drawSwitch(hdc, l.NotifySwitch, a.ui.NotifyNewDevices, true, notifyHover)

	fillSolid(hdc, l.SettingsDivider, colDivider)

	if a.confirmForgetAll {
		drawText(hdc, "Forget all?", a.fonts.bodyStrong, l.ConfirmTitle, colText, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
		a.drawButton(hdc, l.ConfirmCancel, "Cancel", a.fonts.smallStrong, hitTarget{Kind: hitCancelForgetAll}, true, btnSecondary, a.px(6))
		a.drawButton(hdc, l.ConfirmForgetAll, "Forget", a.fonts.smallStrong, hitTarget{Kind: hitConfirmForgetAll}, !a.revokeInFlight, btnDanger, a.px(6))
	} else {
		drawText(hdc, "Forget all devices", a.fonts.bodyStrong, l.ForgetTitle, colText, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX)
		a.drawButton(hdc, l.ForgetAllBtn, "Forget", a.fonts.smallStrong, hitTarget{Kind: hitForgetAll}, canForgetAll(a.ui.Devices) && !a.revokeInFlight, btnDanger, a.px(6))
	}
}

// paintNotice only paints while a short action/poll message exists, so the
// flyout has no permanent footer line.
func (a *trayApp) paintNotice(hdc uintptr, l layout) {
	if a.ui.Notice == "" {
		return
	}
	color := colMuted
	font := a.fonts.small
	switch a.ui.NoticeKind {
	case noticeSuccess:
		color = colGreen
		font = a.fonts.smallStrong
	case noticeError:
		color = colRed
		font = a.fonts.smallStrong
	}
	drawText(hdc, a.ui.Notice, font, l.Notice, color, DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX|DT_END_ELLIPSIS)
}
