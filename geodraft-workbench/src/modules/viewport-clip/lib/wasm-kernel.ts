interface GeometryExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  capacity(): number;
  buffer(): number;
  clip_batch(length: number, west: number, south: number, east: number, north: number): number;
}

export async function loadWasm(bytes: ArrayBuffer) {
  const { instance } = await WebAssembly.instantiate(bytes);
  const wasm = instance.exports as GeometryExports;
  const capacity = wasm.capacity();
  const pointer = wasm.buffer();
  return (input: Float64Array, west: number, south: number, east: number, north: number) => {
    const output = new Float64Array(input.length);
    let length = 0;
    for (let i = 0; i < input.length; i += capacity) {
      const batch = input.subarray(i, i + capacity);
      new Float64Array(wasm.memory.buffer, pointer, batch.length).set(batch);
      const size = wasm.clip_batch(batch.length, west, south, east, north);
      output.set(new Float64Array(wasm.memory.buffer, pointer, size), length);
      length += size;
    }
    return output.slice(0, length);
  };
}
