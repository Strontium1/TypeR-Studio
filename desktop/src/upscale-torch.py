"""One private inference process per batch. Only load tensor weights."""
import io
import os
import struct
import sys

source, sink = sys.stdin.buffer, os.fdopen(os.dup(1), "wb")
os.dup2(2, 1)
import numpy as np
import torch
from safetensors.torch import load
from spandrel import ImageModelDescriptor, ModelLoader
from spandrel.__helpers.canonicalize import canonicalize_state_dict

device = "cpu"
if "cuda" in sys.argv and torch.cuda.is_available():
    device = "cuda"
elif torch.backends.mps.is_available():
    device = "mps"


def prepare(data):
    if "safe" in sys.argv:
        state = load(data)
    else:
        state = torch.load(io.BytesIO(data), map_location="cpu", weights_only=True)
    model = ModelLoader().load_from_state_dict(canonicalize_state_dict(state))
    if (not isinstance(model, ImageModelDescriptor) or model.input_channels not in (1, 3)
            or model.output_channels not in (1, 3) or not 1 <= model.scale <= 8):
        raise ValueError("Unsupported image model")
    model.eval()
    return model


def move(model, target):
    dtype = torch.half if target == "cuda" and model.supports_half else torch.float32
    model.to(device=target, dtype=dtype)
    return dtype


def infer(data, h, w):
    image = np.frombuffer(data, np.float16).reshape(1, 3, h, w).copy()
    if model.input_channels == 1:
        image = np.mean(image, axis=1, keepdims=True)
    result = model(torch.from_numpy(image).to(device=device, dtype=dtype))
    if result.shape[1] == 1:
        result = result.expand(-1, 3, -1, -1)
    if result.shape != (1, 3, h * model.scale, w * model.scale):
        raise ValueError("Invalid image dimensions")
    return result.to(device="cpu", dtype=torch.half).contiguous().numpy()


with torch.inference_mode():
    while header := source.read(12):
        width, height, size = struct.unpack("<III", header)
        data = source.read(size)
        if not width:
            model = prepare(data)
            del data
            try:
                dtype = move(model, device)
            except RuntimeError:
                device = "cpu"
                dtype = move(model, device)
            sink.write(bytes([model.scale, ["cpu", "mps", "cuda"].index(device)]))
        else:
            try:
                out = infer(data, height, width)
            except (RuntimeError, NotImplementedError):
                if device == "cpu":
                    raise
                device = "cpu"
                dtype = move(model, device)
                out = infer(data, height, width)
            sink.write(memoryview(out).cast("B"))
        sink.flush()
