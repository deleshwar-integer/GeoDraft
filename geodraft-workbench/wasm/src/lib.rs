/// Clip packed [x0, y0, x1, y1] segments to a display rectangle. Replaces what `output` held and reuses its memory.
pub fn clip_segments(input: &[f64], west: f64, south: f64, east: f64, north: f64, output: &mut Vec<f64>) {
    output.clear();
    for segment in input.chunks_exact(4) {
        let (x, y) = (segment[0], segment[1]);
        let (dx, dy) = (segment[2] - x, segment[3] - y);
        let mut start: f64 = 0.0;
        let mut end: f64 = 1.0;
        for (p, q) in [(-dx, x - west), (dx, east - x), (-dy, y - south), (dy, north - y)] {
            if p == 0.0 {
                if q < 0.0 {
                    start = f64::INFINITY;
                    break;
                }
            } else if p < 0.0 {
                start = start.max(q / p);
            } else {
                end = end.min(q / p);
            }
        }
        if start <= end {
            output.extend_from_slice(&[x + start * dx, y + start * dy, x + end * dx, y + end * dy]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clips_crossing_and_keeps_boundary_segment() {
        let input = [-2., 1., 4., 1., -1., 3., 3., 3., 0., 0., 0., 2.];
        let mut output = vec![9.; 3];
        clip_segments(&input, 0., 0., 2., 2., &mut output);
        assert_eq!(output, vec![0., 1., 2., 1., 0., 0., 0., 2.]);
    }
}

/// The browser's side: the segments stay in this module's memory between calls.
/// `reserve` makes room and says where to write them, `clip` fills the output, `output` says where it is.
#[cfg(target_arch = "wasm32")]
mod browser {
    use super::clip_segments;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Store {
        segments: Vec<f64>,
        clipped: Vec<f64>,
    }

    // Each worker has a module of its own and calls it from one thread.
    thread_local! {
        static STORE: RefCell<Store> = RefCell::default();
    }

    #[no_mangle]
    pub extern "C" fn reserve(length: usize) -> *mut f64 {
        STORE.with_borrow_mut(|store| {
            // Freeing the old segments first lets the new ones use the same memory.
            store.segments = Vec::new();
            store.segments = vec![0.0; length];
            store.segments.as_mut_ptr()
        })
    }

    #[no_mangle]
    pub extern "C" fn clip(west: f64, south: f64, east: f64, north: f64) -> usize {
        STORE.with_borrow_mut(|store| {
            clip_segments(&store.segments, west, south, east, north, &mut store.clipped);
            store.clipped.len()
        })
    }

    #[no_mangle]
    pub extern "C" fn output() -> *const f64 {
        STORE.with_borrow(|store| store.clipped.as_ptr())
    }

    /// Free both buffers. WASM memory never shrinks, but the next load uses it again.
    #[no_mangle]
    pub extern "C" fn release() {
        STORE.take();
    }
}
