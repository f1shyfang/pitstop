"""Adaptive, bounded sampling. Input is a trusted local filename, never a URL."""
import json
import os
import sys
import cv2

source, output, cap_text = sys.argv[1:]
limit = int(cap_text)
video = cv2.VideoCapture(source)
if not video.isOpened():
    raise RuntimeError("Cannot decode recording")
fps = video.get(cv2.CAP_PROP_FPS)
count = video.get(cv2.CAP_PROP_FRAME_COUNT)
if fps <= 0 or count <= 0:
    raise RuntimeError("Cannot determine video timing")
os.makedirs(output, exist_ok=True)
frames = []
previous = None
last_saved = -10000
for tick in range(int(count / fps * 4) + 1):
    at = tick * 250
    video.set(cv2.CAP_PROP_POS_MSEC, at)
    ok, image = video.read()
    if not ok:
        break
    thumbnail = cv2.resize(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), (160, 90))
    motion = 255 if previous is None else float(cv2.absdiff(previous, thumbnail).mean())
    previous = thumbnail
    if at - last_saved < 1000 and motion < 6:
        continue
    width = min(image.shape[1], 1600)
    image = cv2.resize(image, (width, round(image.shape[0] * width / image.shape[1])))
    filename = f"frame-{tick:06d}.jpg"
    if not cv2.imwrite(os.path.join(output, filename), image, [cv2.IMWRITE_JPEG_QUALITY, 90]):
        raise RuntimeError("Cannot save sampled frame")
    frames.append({"id": f"f{tick:06d}", "timestampMs": at, "filename": filename})
    last_saved = at
    if len(frames) >= limit:
        break
video.release()
print(json.dumps({"frames": frames, "capped": len(frames) >= limit}))
