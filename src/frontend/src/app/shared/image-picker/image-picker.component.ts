import {
    Component,
    ElementRef,
    inject,
    output,
    signal,
    viewChild
} from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { ScannedReceipt, parseReceiptLines } from '../receipt-parser';
import { ReceiptReaderService } from '../receipt-reader.service';

const MAX_BYTES = 10 * 1024 * 1024;

function dollars(cents: number): string {
    return (cents / 100).toFixed(2);
}

@Component({
    selector: 'app-image-picker',
    imports: [IconComponent],
    templateUrl: './image-picker.component.html'
})
export class ImagePickerComponent {
    private readonly reader = inject(ReceiptReaderService);

    private readonly input =
        viewChild.required<ElementRef<HTMLInputElement>>('input');

    // The picked image for the reader, or null while the upload field is shown
    protected readonly bitmap = signal<ImageBitmap | null>(null);
    // The same image for the page to show
    protected readonly url = signal<string | null>(null);
    protected readonly problem = signal<string | null>(null);

    // What was found on the receipt, for the form to take in
    readonly scanned = output<ScannedReceipt>();
    protected readonly reading = signal(false);
    // Reading the same image twice would add its items twice
    protected readonly done = signal(false);
    // What the reading found, shown under the image
    protected readonly note = signal<string | null>(null);

    protected browse(): void {
        this.input().nativeElement.click();
    }

    protected async pick(): Promise<void> {
        const file = this.input().nativeElement.files?.[0];
        if (!file) {
            return;
        }
        this.problem.set(null);
        if (file.size > MAX_BYTES) {
            this.problem.set('That image is larger than 10 MB.');
            this.input().nativeElement.value = '';
            return;
        }

        let bitmap: ImageBitmap;
        try {
            bitmap = await createImageBitmap(file);
        } catch {
            // Not an image, or a format this browser cannot read
            this.problem.set(
                "This browser can't read that image. Try a JPG or PNG."
            );
            this.input().nativeElement.value = '';
            return;
        }

        this.bitmap.set(bitmap);
        this.url.set(URL.createObjectURL(file));
    }

    protected async read(): Promise<void> {
        const bitmap = this.bitmap();
        if (!bitmap || this.reading() || this.done()) {
            return;
        }
        this.problem.set(null);
        this.note.set(null);
        this.reading.set(true);
        try {
            const scan = parseReceiptLines(await this.reader.read(bitmap));
            if (scan.items.length === 0) {
                this.note.set(
                    "Couldn't find any items. Try a brighter, flatter photo, or add them by hand."
                );
                return;
            }
            this.scanned.emit(scan);
            this.done.set(true);
            const added = `Added ${scan.items.length} ${scan.items.length === 1 ? 'item' : 'items'}.`;
            const mismatch = scan.mismatch;
            this.note.set(
                mismatch
                    ? `${added} They add up to $${dollars(mismatch.itemsCents)}, but the receipt says $${dollars(mismatch.subtotalCents)}. Check them against your receipt.`
                    : `${added} Check them against your receipt.`
            );
        } catch {
            this.problem.set("Couldn't read that receipt. Please try again.");
        } finally {
            this.reading.set(false);
        }
    }

    protected clear(): void {
        this.bitmap()?.close();
        this.bitmap.set(null);
        const url = this.url();
        if (url) {
            URL.revokeObjectURL(url);
        }
        this.url.set(null);
        this.problem.set(null);
        this.note.set(null);
        this.done.set(false);
        // Lets the same file be picked again
        this.input().nativeElement.value = '';
    }
}
