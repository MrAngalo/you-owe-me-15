import { CurrencyPipe } from '@angular/common';
import {
    Component,
    ElementRef,
    Injector,
    afterNextRender,
    inject,
    signal,
    viewChild
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { IconComponent } from '../../shared/icon/icon.component';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { ReceiptStatus, STATUS_LABELS } from '../../shared/receipt.service';

interface Person {
    id: number;
    name: string;
    color: string;
}

@Component({
    selector: 'app-split-page',
    imports: [CurrencyPipe, RouterLink, IconComponent, PageHeaderComponent],
    templateUrl: './split-page.component.html',
    styleUrl: './split-page.component.scss'
})
export class SplitPageComponent {
    private readonly injector = inject(Injector);
    private readonly nameInput =
        viewChild<ElementRef<HTMLInputElement>>('friendName');
    private nextPersonId = 1;
    private readonly colors = [
        'bg-ocean text-white dark:bg-gold dark:text-midnight',
        'bg-lime text-teal dark:bg-leaf dark:text-midnight',
        'bg-red text-white dark:bg-coral dark:text-midnight',
        'bg-teal text-white dark:bg-frost dark:text-midnight'
    ];

    protected readonly receiptId =
        inject(ActivatedRoute).snapshot.paramMap.get('id')!;
    protected readonly people = signal<Person[]>([
        {
            id: 0,
            name: 'You',
            color: 'bg-green text-white dark:bg-leaf dark:text-midnight'
        }
    ]);
    protected readonly editingPerson = signal<number | null>(null);
    protected readonly expandedItem = signal<number | null>(null);
    protected readonly status: ReceiptStatus = 'draft';
    protected readonly statusLabels = STATUS_LABELS;
    protected readonly totalCents = 8990;
    protected readonly items = [
        { id: 0, quantity: 2, name: 'Burger', amountCents: 2400 },
        { id: 1, quantity: 1, name: 'Fries', amountCents: 500 },
        { id: 2, quantity: 1, name: 'Pizza', amountCents: 1800 },
        { id: 3, quantity: 1, name: 'Wings + salad', amountCents: 1950 },
        { id: 4, quantity: 1, name: 'Tax + tip + soda', amountCents: 2340 }
    ];

    protected addFriend(): void {
        const id = this.nextPersonId++;
        this.people.update((people) => [
            ...people,
            { id, name: '', color: this.colors[(id - 1) % this.colors.length] }
        ]);
        this.editName(id);
    }

    protected editName(id: number): void {
        this.editingPerson.set(id);
        afterNextRender(
            () => {
                const input = this.nameInput()?.nativeElement;
                input?.focus();
                input?.select();
            },
            { injector: this.injector }
        );
    }

    protected saveName(id: number, value: string): void {
        this.people.update((people) =>
            people.map((person) =>
                person.id === id
                    ? { ...person, name: value.trim() || 'Friend' }
                    : person
            )
        );
        this.editingPerson.set(null);
    }

    protected removeFriend(id: number): void {
        if (id === 0) {
            return;
        }
        this.people.update((people) =>
            people.filter((person) => person.id !== id)
        );
        if (this.editingPerson() === id) {
            this.editingPerson.set(null);
        }
    }

    protected toggleItem(id: number): void {
        this.expandedItem.update((current) => (current === id ? null : id));
    }
}
