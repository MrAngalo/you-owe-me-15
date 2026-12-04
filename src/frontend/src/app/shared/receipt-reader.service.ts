import { Injectable } from '@angular/core';

// Where angular.json copies the OCR worker, engine and English data to
const OCR_PATH = 'tesseract/';

@Injectable({ providedIn: 'root' })
export class ReceiptReaderService {
    // Answers the text of the image, one entry per printed line
    async read(bitmap: ImageBitmap): Promise<string[]> {
        // Loaded on first use, so the first page load does not carry the reader; its exports come in as the default of the package
        const { createWorker, PSM } = (await import('tesseract.js')).default;

        // The worker loads these from inside a blob, which needs full addresses
        const base = new URL(OCR_PATH, document.baseURI).href;
        const worker = await createWorker('eng', undefined, {
            workerPath: `${base}worker.min.js`,
            corePath: base,
            langPath: base
        });
        try {
            // One block of text keeps each description on the same line as its price
            await worker.setParameters({
                tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
                preserve_interword_spaces: '1'
            });
            const { data } = await worker.recognize(this.prepare(bitmap));
            return data.text.split('\n');
        } finally {
            await worker.terminate();
        }
    }

    // Full size and in grays, which is easier on the reader than colors
    private prepare(bitmap: ImageBitmap): HTMLCanvasElement {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        if (context) {
            context.filter = 'grayscale(1) contrast(1.3)';
            context.drawImage(bitmap, 0, 0);
        }
        return canvas;
    }
}
