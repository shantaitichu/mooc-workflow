"""Locate the lecturer in a silent or voiced HeyGem result. No media is written."""
import json
import sys
import os
import cv2

def measure(path, count):
    detector = cv2.CascadeClassifier(os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml"))
    reader = cv2.VideoCapture(path)
    boxes = []
    if not reader.isOpened() or detector.empty():
        return boxes
    try:
        for index in range(count):
            if not reader.grab():
                break
            if index % 5:
                continue
            ok, frame = reader.retrieve()
            if not ok:
                break
            h, w = frame.shape[:2]
            scale = min(1.0, 480 / max(h, w))
            small = cv2.resize(frame, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
            gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            faces = detector.detectMultiScale(gray, 1.1, 5, minSize=(24, 24))
            if not len(faces):
                continue
            x, y, fw, fh = max(faces, key=lambda r: r[2] * r[3])
            sh, sw = gray.shape
            boxes.append([index, (x + fw * .50) / sw, (y + fh * .745) / sh, fw / sw, fh / sh])
    finally:
        reader.release()
    return boxes

if __name__ == "__main__":
    cv2.setNumThreads(2)
    print(json.dumps(measure(sys.argv[1], int(sys.argv[2]))))
