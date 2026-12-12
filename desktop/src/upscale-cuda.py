"""Isolated CUDA child. Frames are verified ONNX bytes or planar FP16 tiles."""
import os
import struct
import sys
from pathlib import Path

packages = Path.cwd() / "packages"
sys.path.insert(0, str(packages))
if os.name == "nt":
    handles = [os.add_dll_directory(str(d)) for d in (packages / "nvidia").glob("*/bin")]
import numpy as np
import onnxruntime as ort

ort.set_default_logger_severity(3)
if os.name == "nt":
    ort.preload_dlls(directory="", msvc=False)
if "CUDAExecutionProvider" not in ort.get_available_providers():
    raise RuntimeError("CUDAExecutionProvider")
tensor = "trt" in sys.argv
if tensor:
    import ctypes as c
    import hashlib
    import hmac
    import tempfile

    libs = Path.cwd() / "trt" / "packages"
    sys.path.insert(0, str(libs))
    if os.name == "nt":
        handles.append(os.add_dll_directory(str(libs / "tensorrt_libs")))
    import tensorrt_bindings as trt

    logger = trt.Logger(trt.Logger.ERROR)
    cu = c.CDLL("cudart64_12.dll" if os.name == "nt" else "libcudart.so.12")


def check(code):
    if code:
        raise RuntimeError(f"CUDA error {code}")


def build(data):
    print("TRT_BUILD", file=sys.stderr, flush=True)
    builder = trt.Builder(logger)
    net = builder.create_network(1 << int(trt.NetworkDefinitionCreationFlag.STRONGLY_TYPED))
    parser = trt.OnnxParser(net, logger)
    if not parser.parse(data):
        raise RuntimeError(str(parser.get_error(0)))
    config = builder.create_builder_config()
    config.set_memory_pool_limit(trt.MemoryPoolType.WORKSPACE, 1024**3)
    profile = builder.create_optimization_profile()
    maximum = (1, 3, 448, 448)
    profile.set_shape("input", (1, 3, 64, 64), maximum, maximum)
    config.add_optimization_profile(profile)
    plan = builder.build_serialized_network(net, config)
    if not plan:
        raise RuntimeError("TensorRT build")
    return bytes(plan)


def load_engine(runtime, data):
    # Plans contain executable code. Bind the signature to this model, GPU and runtime.
    digest = hashlib.sha256(data).hexdigest()
    key = hmac.digest(bytes.fromhex(os.environ["TYPER_PLAN_KEY"]), digest.encode(), "sha256")
    cache = Path.cwd() / "trt" / "engines"
    target = cache / (digest + ".plan")
    try:
        if target.stat().st_size <= 256 * 1024**2:
            blob = target.read_bytes()
            if hmac.compare_digest(blob[:32], hmac.digest(key, blob[32:], "sha256")):
                engine = runtime.deserialize_cuda_engine(blob[32:])
                if engine:
                    return engine
    except (OSError, RuntimeError):
        pass
    plan = build(data)
    engine = runtime.deserialize_cuda_engine(plan)
    if not engine:
        raise RuntimeError("TensorRT engine")
    try:
        cache.mkdir(exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=cache, delete=False) as tmp:
            tmp.write(hmac.digest(key, plan, "sha256"))
            tmp.write(plan)
        os.replace(tmp.name, target)
    except OSError:
        print("TRT_CACHE_ERROR", file=sys.stderr, flush=True)
    return engine


class TensorSession:
    def __init__(self, data):
        self.runtime = trt.Runtime(logger)
        self.engine = load_engine(self.runtime, data)
        self.context = self.engine.create_execution_context()
        self.stream = c.c_void_p()
        check(cu.cudaStreamCreate(c.byref(self.stream)))
        self.buffers = []
        for name, scale in (("input", 1), ("output", 4)):
            if self.engine.get_tensor_dtype(name) != trt.float16:
                raise RuntimeError("TensorRT dtype")
            ptr = c.c_void_p()
            check(cu.cudaMalloc(c.byref(ptr), 448 * 448 * 6 * scale))
            self.buffers.append(ptr)
            if not self.context.set_tensor_address(name, ptr.value):
                raise RuntimeError("TensorRT address")

    def infer(self, pixels):
        if not self.context.set_input_shape("input", pixels.shape):
            raise RuntimeError("TensorRT input")
        shape = tuple(self.context.get_tensor_shape("output"))
        if shape != (1, 3, pixels.shape[2] * 2, pixels.shape[3] * 2):
            raise RuntimeError("TensorRT output")
        out = np.empty(shape, np.float16)
        src, dst = self.buffers
        check(cu.cudaMemcpyAsync(src, c.c_void_p(pixels.ctypes.data), pixels.nbytes, 1, self.stream))
        if not self.context.execute_async_v3(self.stream.value):
            raise RuntimeError("TensorRT execution")
        check(cu.cudaMemcpyAsync(c.c_void_p(out.ctypes.data), dst, out.nbytes, 2, self.stream))
        check(cu.cudaStreamSynchronize(self.stream))
        return out

    def close(self):
        for ptr in self.buffers:
            check(cu.cudaFree(ptr))
        check(cu.cudaStreamDestroy(self.stream))


if "probe" in sys.argv:
    import ctypes
    cuda = ctypes.CDLL("cudart64_12.dll" if os.name == "nt" else "libcudart.so.12")
    devices = ctypes.c_int()
    if cuda.cudaGetDeviceCount(ctypes.byref(devices)) or not devices.value:
        raise RuntimeError("CUDA device")
    sys.exit(0)

source, sink = sys.stdin.buffer, os.fdopen(os.dup(1), "wb")
os.dup2(2, 1)
session = None
while header := source.read(12):
    width, height, size = struct.unpack("<III", header)
    data = source.read(size)
    if not width:
        # Distinguish the symbolic input and output dimensions, as in the web worker.
        data = data.replace(b"\x12\x06height\n\x07\x12\x05width", b"\x12\x06Height\n\x07\x12\x05Width", 1)
        if tensor and session:
            session.close()
        session = None
        if tensor:
            session = TensorSession(data)
        else:
            session = ort.InferenceSession(data, providers=[("CUDAExecutionProvider", {
                "device_id": 0, "cudnn_conv_algo_search": "HEURISTIC"
            })])
            if session.get_providers()[0] != "CUDAExecutionProvider":
                raise RuntimeError("CUDA unavailable")
            session.disable_fallback()
        sink.write(b"OK")
    else:
        pixels = np.frombuffer(data, np.float16).reshape(1, 3, height, width)
        result = session.infer(pixels) if tensor else session.run(["output"], {"input": pixels})[0]
        if result.shape != (1, 3, 2 * height, 2 * width) or result.dtype != np.float16:
            raise RuntimeError("CUDA output")
        sink.write(memoryview(result).cast("B"))
    sink.flush()
