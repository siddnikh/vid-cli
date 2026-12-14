import json
import sys
import time

import cv2
import numpy as np


def mouth_box(face, w, h):
    fx, fy, fw, fh = face[0:4]
    mx1, my1, mx2, my2 = face[10], face[11], face[12], face[13]
    cx, cy = (mx1 + mx2) / 2, (my1 + my2) / 2
    half = max(abs(mx2 - mx1) * 0.8, fw * 0.18)
    x0, x1 = int(max(0, cx - half)), int(min(w, cx + half))
    y0, y1 = int(max(0, cy - fh * 0.12)), int(min(h, cy + fh * 0.2))
    return x0, y0, x1, y1


def eye_box(face, w, h):
    fx, fy, fw, fh = face[0:4]
    ey = (face[5] + face[7]) / 2
    x0, x1 = int(max(0, fx + fw * 0.15)), int(min(w, fx + fw * 0.85))
    y0, y1 = int(max(0, ey - fh * 0.12)), int(min(h, ey + fh * 0.12))
    return x0, y0, x1, y1


def diff(a, b, box):
    x0, y0, x1, y1 = box
    if x1 - x0 < 2 or y1 - y0 < 2:
        return 0.0
    return float(np.mean(cv2.absdiff(a[y0:y1, x0:x1], b[y0:y1, x0:x1]))) / 255.0


def main():
    w, h, model = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
    detector = cv2.FaceDetectorYN.create(model, "", (w, h), 0.6, 0.3, 50)
    size = w * h * 3
    stdin = sys.stdin.buffer
    out = sys.stdout
    prev = None
    frames = 0
    infer = 0.0
    first = None
    while True:
        buf = stdin.read(size)
        if len(buf) < size:
            break
        if first is None:
            first = time.perf_counter()
        frame = np.frombuffer(buf, np.uint8).reshape(h, w, 3)
        started = time.perf_counter()
        _, faces = detector.detect(frame)
        infer += time.perf_counter() - started
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        found = []
        for f in faces if faces is not None else []:
            act = 0.0
            if prev is not None:
                act = max(0.0, diff(gray, prev, mouth_box(f, w, h)) - diff(gray, prev, eye_box(f, w, h)))
            eye_y = (f[5] + f[7]) / 2
            found.append([round(float(v), 4) for v in (f[0] / w, f[1] / h, f[2] / w, f[3] / h, f[14], eye_y / h, act)])
        prev = gray
        out.write(json.dumps({"i": frames, "f": found}) + "\n")
        frames += 1
    total = time.perf_counter() - first if first is not None else 0.0
    out.write(json.dumps({"done": True, "frames": frames, "inferSeconds": round(infer, 3), "loopSeconds": round(total, 3)}) + "\n")
    out.flush()


main()
