import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

/*
 * Draft: still being edited. Ready: the whole total is allocated. Finalized: claims are locked.
 * Settled: every repayment is recorded
 */
export type ReceiptStatus = 'draft' | 'ready' | 'finalized' | 'settled';

export interface Receipt {
    id: string;
    name: string;
    totalCents: number;
    status: ReceiptStatus;
    // The version the claims were locked at, once the receipt is finalized
    version: number;
    // People on the receipt, the user included
    people: number;
    // ISO dates. The last two stay null until the receipt reaches that status
    createdAt: string;
    updatedAt: string;
    finalizedAt: string | null;
    settledAt: string | null;
}

// What the receipt form sends. Money is in integer cents
export interface CreateReceiptRequest {
    name: string;
    // YYYY-MM-DD
    receiptDate: string;
    items: { description: string; priceCents: number }[];
    // Negative for a discount
    adjustments: { name: string; amountCents: number }[];
}

@Injectable({ providedIn: 'root' })
export class ReceiptService {
    private readonly http = inject(HttpClient);

    // Receipts the user created, most recently edited first. Fails with a 401 when nobody is signed in
    list(): Observable<Receipt[]> {
        return this.http.get<Receipt[]>('/api/receipts');
    }

    // Creates a draft and answers its id. Fails with a 400 when the server does not accept the receipt
    create(receipt: CreateReceiptRequest): Observable<{ id: string }> {
        return this.http.post<{ id: string }>('/api/receipts', receipt);
    }
}
