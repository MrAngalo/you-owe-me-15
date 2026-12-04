import {
    Component,
    ElementRef,
    Injector,
    afterNextRender,
    inject,
    signal,
    viewChild
} from '@angular/core';
import { IconComponent } from '../icon/icon.component';

const MAX_BYTES = 10 * 1024 * 1024;

@Component({
    selector: 'app-image-picker',
    imports: [IconComponent],
    templateUrl: './image-picker.component.html'
})
export class ImagePickerComponent {
    private readonly injector = inject(Injector);

    private readonly dropzone = viewChild<ElementRef<HTMLElement>>('dropzone');
    private readonly canvas =
        viewChild<ElementRef<HTMLCanvasElement>>('canvas');
    private readonly input =
        viewChild.required<ElementRef<HTMLInputElement>>('input');

    // The picked image, or null while the upload field is shown
    protected readonly bitmap = signal<ImageBitmap | null>(null);
    // The canvas takes the size the upload field had when the image was picked
    protected readonly size = signal({ width: 0, height: 0 });
    protected readonly problem = signal<string | null>(null);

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

        const box = this.dropzone()?.nativeElement.getBoundingClientRect();
        this.size.set({
            width: Math.round(box?.width ?? bitmap.width),
            height: Math.round(box?.height ?? bitmap.height)
        });
        this.bitmap.set(bitmap);
        afterNextRender(
            { write: () => this.draw(bitmap) },
            {
                injector: this.injector
            }
        );
    }

    protected clear(): void {
        this.bitmap()?.close();
        this.bitmap.set(null);
        this.problem.set(null);
        // Lets the same file be picked again
        this.input().nativeElement.value = '';
    }

    // Fits the whole image inside the canvas, centered
    private draw(bitmap: ImageBitmap): void {
        const canvas = this.canvas()?.nativeElement;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) {
            return;
        }
        const scale = Math.min(
            canvas.width / bitmap.width,
            canvas.height / bitmap.height
        );
        const width = bitmap.width * scale;
        const height = bitmap.height * scale;
        context.drawImage(
            bitmap,
            (canvas.width - width) / 2,
            (canvas.height - height) / 2,
            width,
            height
        );
    }
}
