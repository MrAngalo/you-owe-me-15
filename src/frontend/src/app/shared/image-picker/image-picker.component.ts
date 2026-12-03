import { Component } from '@angular/core';
import { IconComponent } from '../icon/icon.component';

// Images are not stored yet, so the button does nothing
@Component({
    selector: 'app-image-picker',
    imports: [IconComponent],
    templateUrl: './image-picker.component.html'
})
export class ImagePickerComponent {}
