import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { ConfirmDialogComponent } from './shared/confirm-dialog/confirm-dialog.component';

@Component({
    imports: [RouterOutlet, ConfirmDialogComponent],
    selector: 'app-root',
    styleUrl: './app.component.css',
    templateUrl: './app.component.html'
})
export class AppComponent {}
