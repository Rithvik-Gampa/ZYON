const READ_DETAIL = /\b(text|read|letters?|signs?|labels?|says?|written|writing|words?|numbers?|transcribe|translate|ocr|whiteboard|print|documents?|details?|detailed|fine|small|tiny)\b/i;

// Upload a smaller copy only when the source is a large JPEG. Keep its dimensions,
// the original preview, and the exact file for reading or inspecting fine detail.
export async function prepareVisionPhoto(dataUrl: string, task = ''): Promise<string> {
  if (typeof document === 'undefined' || dataUrl.length < 512_000 ||
      !dataUrl.startsWith('data:image/jpeg;base64,') || READ_DETAIL.test(task)) return dataUrl;

  try {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width * height > 16_000_000) return dataUrl;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return dataUrl;
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .91));
    canvas.width = canvas.height = 0;
    if (!blob || blob.type !== 'image/jpeg' || blob.size * 4 / 3 > dataUrl.length * .75) return dataUrl;
    const reader = new FileReader();
    return await new Promise<string>(resolve => {
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : dataUrl);
      reader.onerror = reader.onabort = () => resolve(dataUrl);
      reader.readAsDataURL(blob);
    });
  } catch {
    return dataUrl;
  }
}

