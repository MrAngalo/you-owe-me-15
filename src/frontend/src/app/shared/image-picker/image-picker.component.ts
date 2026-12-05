import {
    Component,
    ElementRef,
    OnDestroy,
    output,
    signal,
    viewChild
} from '@angular/core';
import { imageSize } from 'image-size';
import { IconComponent } from '../icon/icon.component';

const MAX_BYTES = 10 * 1024 * 1024;
// 50 megapixels, about 200 MB decoded. Phone cameras go up to 48
const MAX_PIXELS = 50_000_000;

@Component({
    selector: 'app-image-picker',
    imports: [IconComponent],
    templateUrl: './image-picker.component.html'
})
export class ImagePickerComponent implements OnDestroy {
    private readonly input =
        viewChild.required<ElementRef<HTMLInputElement>>('input');

    // The picked image, or null while the upload field is shown
    protected readonly bitmap = signal<ImageBitmap | null>(null);
    // Lets the image tag show the picked file
    protected readonly previewUrl = signal<string | null>(null);
    protected readonly problem = signal<string | null>(null);

    // Counts the picks, so a slow decode that finishes after a newer pick is dropped
    private latestPick = 0;

    ngOnDestroy(): void {
        // Makes a decode still running count as old
        this.latestPick++;
        // Decoded pixels stay in memory until the bitmap is closed
        this.bitmap()?.close();
        this.revokePreview();
    }

    // The picked image, or null once it is removed. The picker closes the bitmap when it is removed
    readonly imageChange = output<ImageBitmap | null>();

    protected browse(): void {
        this.input().nativeElement.click();
    }

    // True while a picked file is being read, so the page does not act before the image arrives
    readonly loadingChange = output<boolean>();

    protected async pick(): Promise<void> {
        const file = this.input().nativeElement.files?.[0];
        if (!file) {
            return;
        }
        const pick = ++this.latestPick;
        this.loadingChange.emit(true);
        try {
            await this.load(file, pick);
        } finally {
            // An older pick ends after a newer one started, or the image was removed and said so
            if (pick === this.latestPick) {
                this.loadingChange.emit(false);
            }
        }
    }

    private async load(file: File, pick: number): Promise<void> {
        this.problem.set(null);
        if (file.size > MAX_BYTES) {
            this.problem.set('That image is larger than 10 MB.');
            this.input().nativeElement.value = '';
            return;
        }

        let bitmap: ImageBitmap;
        try {
            // Header parsing does not decode pixels. Reject compressed oversized images first.
            const { width, height, type } = imageSize(
                new Uint8Array(await file.arrayBuffer())
            );
            if (pick !== this.latestPick) {
                return;
            }
            // Keep the decoder on known raster formats, never SVG or an unknown fallback.
            if (!['jpg', 'png', 'webp', 'heic', 'heif'].includes(type ?? '')) {
                throw new Error('Unsupported image format');
            }
            if (width <= 0 || height <= 0 || width * height > MAX_PIXELS) {
                this.problem.set(
                    'That image is too large to use. Try a smaller photo.'
                );
                this.input().nativeElement.value = '';
                return;
            }
            bitmap = await createImageBitmap(file);
        } catch {
            // A newer pick, or the picker is gone, has its own say
            if (pick !== this.latestPick) {
                return;
            }
            // Not an image, or a format this browser cannot read
            this.problem.set(
                "This browser can't read that image. Try a JPG or PNG."
            );
            this.input().nativeElement.value = '';
            return;
        }
        if (pick !== this.latestPick) {
            bitmap.close();
            return;
        }
        // A small file can still hold a huge picture, and its pixels are all kept in memory
        if (bitmap.width * bitmap.height > MAX_PIXELS) {
            bitmap.close();
            this.problem.set(
                'That image is too large to use. Try a smaller photo.'
            );
            this.input().nativeElement.value = '';
            return;
        }

        this.bitmap()?.close();
        this.revokePreview();
        this.previewUrl.set(URL.createObjectURL(file));
        this.bitmap.set(bitmap);
        this.imageChange.emit(bitmap);
    }

    protected clear(): void {
        // A decode still running must not bring the removed image back
        this.latestPick++;
        this.loadingChange.emit(false);
        this.bitmap()?.close();
        this.bitmap.set(null);
        this.revokePreview();
        this.previewUrl.set(null);
        this.imageChange.emit(null);
        this.problem.set(null);
        // Lets the same file be picked again
        this.input().nativeElement.value = '';
    }

    // The browser holds the file in memory until its URL is revoked
    private revokePreview(): void {
        const url = this.previewUrl();
        if (url) {
            URL.revokeObjectURL(url);
        }
    }
}
