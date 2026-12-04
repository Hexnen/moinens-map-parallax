"""Apparent displacement between two live frames (dev/lens-ab.mjs shots): NCC block matching (gain / offset invariant, so a
brightness-only change reads ~0), sub-pixel. python dev/lens-ab.py a.png b.png cx cy [rmax] -> |d| mean / p90 / max, radial mean
(+ = away from (cx, cy)), blocks. A pure brightness effect must give ~0 (the light alone, without the texture, is the control)."""
import sys, numpy as np, cv2

def flow(A, B, cx, cy, rmax, blk=24, srch=5, step=20):
    H, W = A.shape; out = []
    for y in range(srch, H - blk - srch, step):
        for x in range(srch, W - blk - srch, step):
            ux, uy = x + blk / 2 - cx, y + blk / 2 - cy
            if rmax and ux * ux + uy * uy > rmax * rmax: continue
            t = A[y:y + blk, x:x + blk]
            if t.std() < 0.02: continue
            r = cv2.matchTemplate(B[y - srch:y + blk + srch, x - srch:x + blk + srch], t, cv2.TM_CCOEFF_NORMED)
            _, mv, _, (px, py) = cv2.minMaxLoc(r)
            if mv < 0.6: continue
            def sub(row, i): return 0.0 if i <= 0 or i >= len(row) - 1 else 0.5 * (row[i - 1] - row[i + 1]) / (row[i - 1] - 2 * row[i] + row[i + 1] + 1e-9)
            dx, dy = px + sub(r[py, :], px) - srch, py + sub(r[:, px], py) - srch
            rr = np.hypot(ux, uy) + 1e-6
            out.append((dx, dy, (dx * ux + dy * uy) / rr))
    return np.array(out)

def luma(p):
    a = cv2.imread(p, cv2.IMREAD_COLOR).astype(np.float32) / 255
    return a[..., 0] * 0.0722 + a[..., 1] * 0.7152 + a[..., 2] * 0.2126

if __name__ == "__main__":
    a, b, cx, cy = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4])
    rmax = float(sys.argv[5]) if len(sys.argv) > 5 else 0
    f = flow(luma(a), luma(b), cx, cy, rmax)
    m = np.hypot(f[:, 0], f[:, 1])
    print(f"|d| mean {m.mean():.2f} p90 {np.percentile(m, 90):.2f} max {m.max():.2f} px, radial {f[:, 2].mean():+.2f} px, blocks {len(f)}")
