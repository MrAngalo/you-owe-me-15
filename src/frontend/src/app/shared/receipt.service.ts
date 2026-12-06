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

// An edit stays on the page, so saving takes at least this long to show that it happened
export const MIN_SAVE_MS = 1000;

export interface Receipt {
    id: string;
    name: string;
    totalCents: number;
    status: ReceiptStatus;
    // People on the receipt, the user included
    people: number;
    // ISO dates
    createdAt: string;
    updatedAt: string;
}

// What the receipt form sends. Money is in integer cents
export interface CreateReceiptRequest {
    name: string;
    // YYYY-MM-DD
    receiptDate: string;
    // The id is the one the saved receipt has for the row, a new row has none
    items: { id?: string; description: string; priceCents: number }[];
    // Negative for a discount
    adjustments: { id?: string; name: string; amountCents: number }[];
    // Only an update sends it, a new receipt is always a draft
    status?: ReceiptStatus;
}

// One receipt as the form holds it, to fill the form in again. Money is in integer cents
export interface ReceiptDetail extends CreateReceiptRequest {
    id: string;
    // Every saved row has its id
    items: { id: string; description: string; priceCents: number }[];
    adjustments: { id: string; name: string; amountCents: number }[];
    status: ReceiptStatus;
    // Whether a photo was kept with the receipt
    hasImage: boolean;
}

// The ids a saved receipt has for the rows that were sent, in the order they were sent
export interface SavedReceipt {
    id: string;
    items: string[];
    adjustments: string[];
}

// What the owner has split a receipt into, as the split page holds it
export interface Split {
    /*
     * The other people, the owner is not listed. A new person is sent with an id of the page's own.
     * Whether a person is paid is read with the split and saved on its own, a split save leaves it
     */
    people: { id?: string; name: string; paid?: boolean }[];
    /*
     * What one person pays of one line. A line is named by its id, a person by the id they were
     * sent with, null for the owner. 100 is the whole line, a line with no rows is not allocated
     */
    allocations: {
        lineId: string;
        personId: string | null;
        percent: number;
    }[];
}

// One line of a receipt as it was when its split was read, an item or an adjustment
export interface SplitLine {
    id: string;
    name: string;
    amountCents: number;
}

// A split with the lines of the receipt it was read against, items first and then adjustments
export interface SplitDetail extends Split {
    lines: SplitLine[];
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

    // Reads the receipt in the image. Fails with a 422 when no items could be read, and a 502 when scanning is down
    scan(image: Blob): Observable<ScannedReceipt> {
        return this.http.post<ScannedReceipt>('/api/receipts/scan', image, {
            headers: { 'Content-Type': image.type }
        });
    }

    /*
     * Creates a draft and answers its id. The receipt goes as JSON text and the required photo
     * as a file, in a single multipart request. Fails with a 400 when the server does not
     * accept the receipt or the photo
     */
    create(
        receipt: CreateReceiptRequest,
        image: Blob
    ): Observable<{ id: string }> {
        const form = new FormData();
        form.append('receipt', JSON.stringify(receipt));
        form.append('image', image, 'receipt.jpg');
        return this.http.post<{ id: string }>('/api/receipts', form);
    }

    /*
     * Replaces what a receipt holds, in the same form as create but without a photo, the photo is
     * set when the receipt is created and stays with it. A row sent with its id is updated, which
     * keeps its split, a row without one is added and a row left out is deleted. Answers the ids
     * of the rows, to send back for the ones that are new. Fails with a 404 when there is no
     * receipt with that id, and a 400 when the server does not accept the receipt
     */
    update(
        id: string,
        receipt: CreateReceiptRequest
    ): Observable<SavedReceipt> {
        const form = new FormData();
        form.append('receipt', JSON.stringify(receipt));
        return this.http.put<SavedReceipt>(`/api/receipts/${id}`, form);
    }

    // The split of a receipt the user created. Fails with a 404 when there is none with that id
    getSplit(id: string): Observable<SplitDetail> {
        return this.http.get<SplitDetail>(`/api/receipts/${id}/split`);
    }

    /*
     * Replaces the split of a receipt, its status stays as it is. A person sent with their id is
     * kept, a person without one is added and a person left out is removed. Answers the ids of
     * the people, to send back for the new ones. Fails with a 404 when there is no receipt with
     * that id, and a 400 when the server does not accept the split
     */
    saveSplit(
        id: string,
        split: Split
    ): Observable<{ id: string; people: string[] }> {
        return this.http.put<{ id: string; people: string[] }>(
            `/api/receipts/${id}/split`,
            split
        );
    }

    /*
     * Replaces who is paid on a receipt. The ids are the people who are paid, everyone else on the
     * receipt is not. The split stays as it is. Fails with a 404 when there is no receipt with that
     * id, and a 400 when the server does not accept the list
     */
    savePaid(id: string, paid: string[]): Observable<{ id: string }> {
        return this.http.put<{ id: string }>(`/api/receipts/${id}/paid`, {
            paid
        });
    }

    // Deletes a receipt with its photo. Fails with a 404 when there is no receipt with that id
    delete(id: string): Observable<void> {
        return this.http.delete<void>(`/api/receipts/${id}`);
    }
}
