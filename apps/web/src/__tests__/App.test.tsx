// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../auth/AuthContext.js';
import { FormField, Pagination, StatusBadge } from '../components/Primitives.js';
import LoginPage from '../pages/LoginPage.js';

describe('Stage 9: Frontend components', () => {
  it('renders StatusBadge, FormField, and Pagination accessibly', () => {
    render(
      <div>
        <StatusBadge status="GENERATED" />
        <FormField id="demo-input" label="Candidate ID" error="Required">
          <input id="demo-input" />
        </FormField>
        <Pagination page={1} hasNext={true} onPrev={() => undefined} onNext={() => undefined} />
      </div>,
    );

    expect(screen.getByText('GENERATED')).toBeInTheDocument();
    expect(screen.getByLabelText('Candidate ID')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Required');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
  });

  it('LoginPage allows selecting a role and submitting', async () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </AuthProvider>,
    );

    const select = screen.getByLabelText('Role');
    fireEvent.change(select, { target: { value: 'ADMIN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    expect((select as HTMLSelectElement).value).toBe('ADMIN');
  });
});
