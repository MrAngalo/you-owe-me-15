import {
    Component,
    ElementRef,
    computed,
    inject,
    signal,
    viewChild
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
    ActivatedRoute,
    NavigationEnd,
    Router,
    RouterLink,
    RouterLinkActive,
    RouterOutlet
} from '@angular/router';
import { filter, fromEvent, map } from 'rxjs';
import { AuthService } from '../../shared/auth.service';
import { IconComponent } from '../../shared/icon/icon.component';
import { ThemeService } from '../theme.service';

/*
 * Set as the route data of a layout route. "public": landing and account pages, "app": pages
 * for a signed-in user
 */
type LayoutVariant = 'public' | 'app';

// Where the header nav replaces the menu button: `md` on public pages, `lg` on app pages
const DESKTOP_QUERY: Record<LayoutVariant, string> = {
    public: '(min-width: 768px)',
    app: '(min-width: 1024px)'
};

@Component({
    selector: 'app-base-layout',
    imports: [RouterLink, RouterLinkActive, RouterOutlet, IconComponent],
    templateUrl: './base-layout.component.html',
    styleUrl: './base-layout.component.scss',
    host: {
        // Keeps the footer at the bottom when the content is shorter than the viewport
        class: 'flex min-h-screen flex-col'
    }
})
export class BaseLayoutComponent {
    protected readonly theme = inject(ThemeService);
    private readonly auth = inject(AuthService);
    private readonly router = inject(Router);

    private readonly variant: LayoutVariant =
        inject(ActivatedRoute).snapshot.data['variant'];

    protected readonly isApp = this.variant === 'app';

    private readonly url = toSignal(
        this.router.events.pipe(
            filter((event) => event instanceof NavigationEnd),
            map((event) => event.urlAfterRedirects)
        ),
        { initialValue: this.router.url }
    );
    // The dashboard and every page about a receipt belong to the Receipts link
    protected readonly receiptsActive = computed(() =>
        /^\/(dashboard|receipts)([/?#]|$)/.test(this.url())
    );
    protected readonly signingOut = signal(false);

    private readonly drawer =
        viewChild.required<ElementRef<HTMLDialogElement>>('drawer');

    constructor() {
        /*
         * This listens if browser width changes, if hamburger menu is open and
         * the window becomes too wide, it will close the menu
         */
        fromEvent<MediaQueryListEvent>(
            matchMedia(DESKTOP_QUERY[this.variant]),
            'change'
        )
            .pipe(
                filter((event) => event.matches),
                takeUntilDestroyed()
            )
            .subscribe(() => this.closeMenu());
    }

    protected openMenu(): void {
        this.drawer().nativeElement.showModal();
    }

    protected closeMenu(): void {
        this.drawer().nativeElement.close();
    }

    // The panel fills the dialog, so a click that lands on the dialog itself hit the backdrop
    protected onDrawerClick(event: MouseEvent): void {
        if (event.target === this.drawer().nativeElement) {
            this.closeMenu();
        }
    }

    protected signOut(): void {
        if (this.signingOut()) {
            return;
        }
        this.signingOut.set(true);
        this.auth.signOut().subscribe({
            next: () => {
                this.closeMenu();
                this.router.navigateByUrl('/sign-in');
            },
            error: () => this.signingOut.set(false)
        });
    }
}
