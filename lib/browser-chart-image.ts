const SUPPORTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export async function prepareChartImage(
  file: File,
  options: { maxInputBytes?: number; maxDataUrlChars?: number; maxDimension?: number } = {},
): Promise<string> {
  const maxInputBytes = options.maxInputBytes ?? 12 * 1024 * 1024;
  const maxDataUrlChars = options.maxDataUrlChars ?? 5_800_000;
  const maxDimension = options.maxDimension ?? 2200;

  if (!SUPPORTED_IMAGE_TYPES.has(file.type)) {
    throw new Error('Supported chart formats: PNG, JPEG and WebP.');
  }
  if (file.size <= 0 || file.size > maxInputBytes) {
    throw new Error(`Image must be smaller than ${Math.round(maxInputBytes / 1024 / 1024)} MB.`);
  }

  const sourceUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    const decoded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The selected image could not be decoded.'));
    });
    image.src = sourceUrl;
    await decoded;

    if (!image.naturalWidth || !image.naturalHeight) {
      throw new Error('The selected image has invalid dimensions.');
    }
    if (image.naturalWidth * image.naturalHeight > 40_000_000) {
      throw new Error('Image dimensions are too large to process safely. Crop the chart and retry.');
    }

    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image processing is unavailable in this browser.');

    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    for (const quality of [0.88, 0.8, 0.72, 0.64, 0.56, 0.48]) {
      const encoded = canvas.toDataURL('image/jpeg', quality);
      if (encoded.length <= maxDataUrlChars) return encoded;
    }
    throw new Error('Compressed chart image is still too large. Choose a smaller image.');
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}
