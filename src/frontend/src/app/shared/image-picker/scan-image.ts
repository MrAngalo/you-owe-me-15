// The longest side the model reads. A phone photo is several times larger, and only takes longer to read
const MAX_SIDE = 1600;

/*
 * Re-encodes a picked image as a JPEG that is at most MAX_SIDE pixels on its longest side. This
 * also turns formats the server does not read (HEIC, a transparent PNG) into one it does
 */
export function toScanImage(bitmap: ImageBitmap): Promise<Blob> {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    // A very narrow image would round to nothing, and an empty canvas cannot be encoded
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));

    const context = canvas.getContext('2d');
    if (!context) {
        return Promise.reject(new Error('The canvas is not available'));
    }
    // A JPEG has no transparency, which would turn black
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    return new Promise((resolve, reject) =>
        canvas.toBlob(
            (blob) =>
                blob
                    ? resolve(blob)
                    : reject(new Error('The image could not be encoded')),
            'image/jpeg',
            0.9
        )
    );
}
