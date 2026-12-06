import { Component, computed, input } from '@angular/core';

export type IconName =
    | 'alert'
    | 'arrow-left'
    | 'arrow-right'
    | 'calc'
    | 'camera'
    | 'check'
    | 'close'
    | 'image'
    | 'instagram'
    | 'itemized'
    | 'link'
    | 'lock'
    | 'logout'
    | 'mail'
    | 'menu'
    | 'moon'
    | 'network'
    | 'payment'
    | 'pencil'
    | 'percent'
    | 'plus'
    | 'receipt'
    | 'sun'
    | 'tag'
    | 'tiktok'
    | 'trash'
    | 'wallet'
    | 'x';

@Component({
    selector: 'app-icon',
    template: '',
    styleUrl: './icon.component.scss',
    host: {
        '[style.--icon]': 'url()',
        '[style.color]': 'color()'
    }
})
export class IconComponent {
    readonly name = input.required<IconName>();
    readonly color = input<string>();
    protected readonly url = computed(
        () => `url(images/icons/${this.name()}.svg)`
    );
}
