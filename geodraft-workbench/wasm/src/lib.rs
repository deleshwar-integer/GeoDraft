/// Clip packed [x0, y0, x1, y1] segments to a display rectangle.
pub fn clip_segments(input: &[f64], west: f64, south: f64, east: f64, north: f64) -> Vec<f64> {
    let mut output = Vec::new();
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
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clips_crossing_and_keeps_boundary_segment() {
        let input = [-2., 1., 4., 1., -1., 3., 3., 3., 0., 0., 0., 2.];
        assert_eq!(
            clip_segments(&input, 0., 0., 2., 2.),
            vec![0., 1., 2., 1., 0., 0., 0., 2.]
        );
    }
}

#[cfg(target_arch = "wasm32")]
mod browser {
    use super::clip_segments;
    const CAPACITY: usize = 32_768 * 4;
    static mut BUFFER: [f64; CAPACITY] = [0.0; CAPACITY];

    #[no_mangle]
    pub extern "C" fn capacity() -> usize {
        CAPACITY
    }

    #[no_mangle]
    pub extern "C" fn buffer() -> *mut f64 {
        std::ptr::addr_of_mut!(BUFFER).cast()
    }

    #[no_mangle]
    pub extern "C" fn clip_batch(length: usize, west: f64, south: f64, east: f64, north: f64) -> usize {
        if length > CAPACITY || length % 4 != 0 {
            return 0;
        }
        let ptr = buffer();
        // The worker uses one synchronous call at a time and never shares this memory.
        unsafe {
            let input = std::slice::from_raw_parts(ptr, length);
            let result = clip_segments(input, west, south, east, north);
            std::ptr::copy_nonoverlapping(result.as_ptr(), ptr, result.len());
            result.len()
        }
    }
}
