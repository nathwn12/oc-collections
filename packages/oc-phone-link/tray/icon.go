package main

import (
	"math"
	"syscall"
	"unsafe"
)

var (
	iconUser32   = syscall.NewLazyDLL("user32.dll")
	iconGdi32    = syscall.NewLazyDLL("gdi32.dll")
	iconKernel32 = syscall.NewLazyDLL("kernel32.dll")

	pIconCreateDIBSection   = iconGdi32.NewProc("CreateDIBSection")
	pIconCreateBitmap       = iconGdi32.NewProc("CreateBitmap")
	pIconCreateIconIndirect = iconUser32.NewProc("CreateIconIndirect")
	pIconDeleteObject       = iconGdi32.NewProc("DeleteObject")
	pDestroyIcon            = iconUser32.NewProc("DestroyIcon")
	pIconRtlMoveMemory      = iconKernel32.NewProc("RtlMoveMemory")
)

type bitmapInfoHeader struct {
	BiSize          uint32
	BiWidth         int32
	BiHeight        int32
	BiPlanes        uint16
	BiBitCount      uint16
	BiCompression   uint32
	BiSizeImage     uint32
	BiXPelsPerMeter int32
	BiYPelsPerMeter int32
	BiClrUsed       uint32
	BiClrImportant  uint32
}

type iconInfo struct {
	FIcon    int32
	XHotspot uint32
	YHotspot uint32
	HbmMask  uintptr
	HbmColor uintptr
}

func clamp01(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}

func blendColor(dst *[3]float64, src [3]float64, a float64) {
	a = clamp01(a)
	for i := 0; i < 3; i++ {
		dst[i] = dst[i]*(1-a) + src[i]*a
	}
}

// generateIconPixels paints the tray icon from scratch: a #4DD4E8 rounded
// square with two interlocking dark chain links. Pixels are top-down BGRA.
func generateIconPixels(size int) []byte {
	if size < 8 {
		size = 8
	}
	px := make([]byte, size*size*4)
	fsize := float64(size)
	half := fsize * 0.46
	rad := fsize * 0.22
	c1x, c1y := fsize*0.38, fsize*0.61
	c2x, c2y := fsize*0.62, fsize*0.39
	ringR := fsize * 0.17
	ringHalf := fsize * 0.052
	gap := fsize * 0.055
	accent := [3]float64{0x4D, 0xD4, 0xE8}
	glyph := [3]float64{0x0B, 0x16, 0x20}
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			fx := float64(x) + 0.5
			fy := float64(y) + 0.5
			qx := math.Abs(fx-fsize/2) - half + rad
			qy := math.Abs(fy-fsize/2) - half + rad
			outside := math.Hypot(math.Max(qx, 0), math.Max(qy, 0))
			inside := math.Min(math.Max(qx, qy), 0)
			boxDist := outside + inside - rad
			cov := clamp01(0.5 - boxDist)
			if cov <= 0 {
				continue
			}
			d1 := math.Abs(math.Hypot(fx-c1x, fy-c1y)-ringR) - ringHalf
			d2 := math.Abs(math.Hypot(fx-c2x, fy-c2y)-ringR) - ringHalf
			a1 := clamp01(0.5 - d1)
			a2 := clamp01(0.5 - d2)
			halo := 0.0
			if d2 >= 0 && d2 < gap {
				halo = clamp01(1 - d2/gap)
			}
			col := accent
			blendColor(&col, glyph, a1)
			blendColor(&col, accent, halo*a1)
			blendColor(&col, glyph, a2)
			idx := (y*size + x) * 4
			px[idx] = uint8(math.Round(col[2]))
			px[idx+1] = uint8(math.Round(col[1]))
			px[idx+2] = uint8(math.Round(col[0]))
			px[idx+3] = uint8(math.Round(cov * 255))
		}
	}
	return px
}

func createIconFromPixels(pixels []byte, size int) uintptr {
	if size < 8 || len(pixels) < size*size*4 {
		return 0
	}
	bmi := bitmapInfoHeader{
		BiSize:        uint32(unsafe.Sizeof(bitmapInfoHeader{})),
		BiWidth:       int32(size),
		BiHeight:      int32(-size),
		BiPlanes:      1,
		BiBitCount:    32,
		BiCompression: 0, // BI_RGB
	}
	var bits uintptr
	colorBmp, _, _ := pIconCreateDIBSection.Call(
		0,
		uintptr(unsafe.Pointer(&bmi)),
		0, // DIB_RGB_COLORS
		uintptr(unsafe.Pointer(&bits)),
		0,
		0,
	)
	if colorBmp == 0 || bits == 0 {
		return 0
	}
	pIconRtlMoveMemory.Call(bits, uintptr(unsafe.Pointer(&pixels[0])), uintptr(size*size*4))
	rowBytes := ((size + 15) / 16) * 2
	maskBits := make([]byte, rowBytes*size)
	maskBmp, _, _ := pIconCreateBitmap.Call(
		uintptr(size),
		uintptr(size),
		1,
		1,
		uintptr(unsafe.Pointer(&maskBits[0])),
	)
	if maskBmp == 0 {
		pIconDeleteObject.Call(colorBmp)
		return 0
	}
	ii := iconInfo{FIcon: 1, HbmMask: maskBmp, HbmColor: colorBmp}
	hIcon, _, _ := pIconCreateIconIndirect.Call(uintptr(unsafe.Pointer(&ii)))
	pIconDeleteObject.Call(colorBmp)
	pIconDeleteObject.Call(maskBmp)
	return hIcon
}

func makeAppIcon(size int) uintptr {
	if size < 8 {
		size = 8
	}
	return createIconFromPixels(generateIconPixels(size), size)
}
