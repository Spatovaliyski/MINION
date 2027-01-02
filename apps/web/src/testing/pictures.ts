/** A file that starts like an MP4 video, which is all that is looked at. */
export const videoFile = (name = 'clip.mp4', bytes = 100): File => {
  const data = new Uint8Array(bytes);
  data.set([0, 0, 0, 24, ...[...'ftypisom'].map(char => char.charCodeAt(0))]);
  return new File([data], name, { type: 'video/mp4' });
};

/** A file that starts like a PNG of this size, which is all that is looked at. */
export const pngFile = (name = 'shot.png', type = 'image/png', bytes = 40, width = 10): File => {
  const data = new Uint8Array(bytes);
  data.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(data.buffer).setUint32(16, width);
  new DataView(data.buffer).setUint32(20, 10);
  return new File([data], name, { type });
};
