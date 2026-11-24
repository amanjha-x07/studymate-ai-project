import type { ImageAttachment } from '../types/study';

const MAX_FILE_BYTES = 6 * 1024 * 1024; // 6 MB

export async function readImageFile(file: File): Promise<ImageAttachment> {
  const mime = file.type.toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';

  let normalizedMime: 'image/png' | 'image/jpeg' | null = null;
  if (mime === 'image/png' || (!mime && ext === 'png')) {
    normalizedMime = 'image/png';
  } else if (
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    (!mime && (ext === 'jpg' || ext === 'jpeg'))
  ) {
    normalizedMime = 'image/jpeg';
  }

  if (!normalizedMime) {
    throw new Error('Please upload a PNG, JPG, or JPEG image.');
  }

  if (file.size === 0) {
    throw new Error('The selected image file appears to be empty.');
  }

  if (file.size > MAX_FILE_BYTES) {
    throw new Error('Image is too large. Please select an image smaller than 6 MB.');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read the selected image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.readAsDataURL(file);
  });

  const base64Data = dataUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  if (!base64Data) {
    throw new Error('The image file could not be processed. Please try another photo.');
  }

  return {
    mimeType: normalizedMime,
    data: base64Data,
    previewUrl: dataUrl,
    name: file.name,
  };
}
