import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

/*
 * Draft: still being edited. Ready: the whole total is allocated. Finalized: claims are locked.
 * Settled: every repayment is recorded
 */
export type ReceiptStatus = 'draft' | 'ready' | 'finalized' | 'settled';

// How each status is named, in the order they are listed
export const STATUS_LABELS: Record<ReceiptStatus, string> = {
    draft: 'Draft',
    ready: 'Ready to finalize',
    finalized: 'Finalized',
    settled: 'Settled'
};
export const RECEIPT_STATUSES = Object.keys(STATUS_LABELS) as ReceiptStatus[];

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
    // Only an update sends it, a new receipt is always a draft
    status?: ReceiptStatus;
}

// One receipt as the form holds it, to fill the form in again. Money is in integer cents
export interface ReceiptDetail extends CreateReceiptRequest {
    id: string;
    status: ReceiptStatus;
    // Whether a photo was kept with the receipt
    hasImage: boolean;
}

// What reading a photo of a receipt gives the form to fill in. Money is in integer cents
export interface ScannedReceipt {
    // Null when the receipt does not show one
    merchant: string | null;
    // YYYY-MM-DD, or null when no date could be read
    date: string | null;
    items: { description: string; priceCents: number }[];
    // Tax, tip and discounts, a discount is negative
    adjustments: { name: string; amountCents: number }[];
    // The total printed on the receipt, null when it could not be read
    totalCents: number | null;
}

@Injectable({ providedIn: 'root' })
export class ReceiptService {
    private readonly http = inject(HttpClient);

    // Receipts the user created, most recently edited first. Fails with a 401 when nobody is signed in
    list(): Observable<Receipt[]> {
        return this.http.get<Receipt[]>('/api/receipts');
    }

    // A receipt the user created. Fails with a 404 when there is none with that id
    get(id: string): Observable<ReceiptDetail> {
        return this.http.get<ReceiptDetail>(`/api/receipts/${id}`);
    }

    // The photo kept with a receipt. Fails with a 404 when it has none
    image(id: string): Observable<Blob> {
        return this.http.get(`/api/receipts/${id}/image`, {
            responseType: 'blob'
        });
    }

    // Reads the receipt in the image. Fails with a 422 when no items could be read, and a 502 when scanning is down
    scan(image: Blob): Observable<ScannedReceipt> {
        return this.http.post<ScannedReceipt>('/api/receipts/scan', image, {
            headers: { 'Content-Type': image.type }
        });
    }

    /*
     * Creates a draft and answers its id. The receipt goes as JSON text and the photo, when there
     * is one, as a file, in a single multipart request. Fails with a 400 when the server does not
     * accept the receipt or the photo
     */
    create(
        receipt: CreateReceiptRequest,
        image: Blob | null
    ): Observable<{ id: string }> {
        const form = new FormData();
        form.append('receipt', JSON.stringify(receipt));
        if (image) {
            form.append('image', image, 'receipt.jpg');
        }
        return this.http.post<{ id: string }>('/api/receipts', form);
    }

    /*
     * Replaces what a receipt holds, in the same form as create. The photo sent takes the place of
     * the old one, and none sent removes it. Fails with a 404 when there is no receipt with that
     * id, and a 400 when the server does not accept the receipt or the photo
     */
    update(
        id: string,
        receipt: CreateReceiptRequest,
        image: Blob | null
    ): Observable<{ id: string }> {
        const form = new FormData();
        form.append('receipt', JSON.stringify(receipt));
        if (image) {
            form.append('image', image, 'receipt.jpg');
        }
        return this.http.put<{ id: string }>(`/api/receipts/${id}`, form);
    }

    // Deletes a receipt with its photo. Fails with a 404 when there is no receipt with that id
    delete(id: string): Observable<void> {
        return this.http.delete<void>(`/api/receipts/${id}`);
    }
}
