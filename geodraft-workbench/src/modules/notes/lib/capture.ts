import { cropOf, screenshotName } from './files';

export const canCapture = () => typeof navigator.mediaDevices?.getDisplayMedia === 'function';

/** The page needs a moment to close what is in front of the map, and the browser to show its own message bar. */
const SETTLE_MS = 500;

/** A picture of `element` as it is on screen. The browser asks the person first. Null when they say no. */
export async function captureElement(element: HTMLElement): Promise<File | null> {
  let stream: MediaStream;
  try {
    // Chrome and Edge offer this tab at once with preferCurrentTab. Other browsers ask which window it is.
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false, preferCurrentTab: true } as DisplayMediaStreamOptions);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') return null;
    throw error;
  }
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    await new Promise(done => setTimeout(done, SETTLE_MS));
    const page = { width: window.innerWidth, height: window.innerHeight };
    const { left, top, width, height } = cropOf(element.getBoundingClientRect(), page, { width: video.videoWidth, height: video.videoHeight });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.drawImage(video, left, top, width, height, 0, 0, width, height);
    const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/png'));
    if (!blob) throw new Error('The screenshot could not be made. Take one with your computer and paste it instead.');
    return new File([blob], screenshotName(new Date()), { type: 'image/png' });
  } finally {
    stream.getTracks().forEach(track => track.stop());
  }
}
