import { Routes } from '@angular/router';
import { BaseLayoutComponent } from './layout/base-layout/base-layout.component';
import { DashboardPageComponent } from './pages/dashboard-page/dashboard-page.component';
import { LandingPageComponent } from './pages/landing-page/landing-page.component';
import { ReceiptFormPageComponent } from './pages/receipt-form-page/receipt-form-page.component';
import { SplitPageComponent } from './pages/split-page/split-page.component';
import { SummaryPageComponent } from './pages/summary-page/summary-page.component';
import { unsavedChangesGuard } from './shared/unsaved-changes.guard';
import { ForgotPasswordPageComponent } from './pages/auth/forgot-password-page/forgot-password-page.component';
import { RegisterPageComponent } from './pages/auth/register-page/register-page.component';
import { ResetPasswordPageComponent } from './pages/auth/reset-password-page/reset-password-page.component';
import { SignInPageComponent } from './pages/auth/sign-in-page/sign-in-page.component';

// Each layout route wraps its pages in the layout, the variant picks the header, menu and footer
export const routes: Routes = [
    {
        path: '',
        component: BaseLayoutComponent,
        data: { variant: 'public' },
        children: [
            {
                path: '',
                component: LandingPageComponent,
                title: 'You Owe Me 15'
            },
            {
                path: 'sign-in',
                component: SignInPageComponent,
                title: 'Sign in - You Owe Me 15'
            },
            {
                path: 'register',
                component: RegisterPageComponent,
                title: 'Create account - You Owe Me 15'
            },
            {
                path: 'forgot-password',
                component: ForgotPasswordPageComponent,
                title: 'Forgot password - You Owe Me 15'
            },
            {
                path: 'reset-password',
                component: ResetPasswordPageComponent,
                title: 'Reset password - You Owe Me 15'
            }
        ]
    },
    {
        path: '',
        component: BaseLayoutComponent,
        data: { variant: 'app' },
        children: [
            {
                path: 'dashboard',
                component: DashboardPageComponent,
                title: 'Your receipts - You Owe Me 15'
            },
            {
                path: 'receipts/new',
                component: ReceiptFormPageComponent,
                canDeactivate: [unsavedChangesGuard],
                title: 'New receipt - You Owe Me 15'
            },
            {
                // The same form as a new receipt, filled in with the saved one
                path: 'receipts/:id/edit',
                component: ReceiptFormPageComponent,
                canDeactivate: [unsavedChangesGuard],
                title: 'Edit receipt - You Owe Me 15',
                data: { mode: 'edit' }
            },
            {
                path: 'receipts/:id/split',
                component: SplitPageComponent,
                canDeactivate: [unsavedChangesGuard],
                title: 'Split the receipt - You Owe Me 15'
            },
            {
                path: 'receipts/:id/summary',
                component: SummaryPageComponent,
                canDeactivate: [unsavedChangesGuard],
                title: 'Summary - You Owe Me 15'
            }
        ]
    }
];
