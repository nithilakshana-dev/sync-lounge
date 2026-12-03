import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProfileModal from './ProfileModal';

const currentUser = {
  id: 'profile-user',
  username: 'Alice',
  tag_code: '1234',
  is_guest: true,
  theme: 'dark',
};

describe('ProfileModal settings', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requires all password checklist items before enabling the update', () => {
    render(
      <ProfileModal
        currentUser={currentUser}
        onClose={() => {}}
        onUpdateUser={() => {}}
        onPreviewTheme={() => {}}
        apiUrl="http://api.test"
      />
    );

    const updateButton = screen.getByRole('button', { name: 'Update Password' });
    expect(updateButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'short' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'short' },
    });
    expect(updateButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'secure-pass' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'secure-pass' },
    });
    expect(updateButton).toBeEnabled();
  });

  it('reverts unsaved changes on close and announces a successful profile save', async () => {
    const onClose = vi.fn();
    const onPreviewTheme = vi.fn();
    const onUpdateUser = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ...currentUser, username: 'Alice Updated', theme: 'dark' }),
    })));

    const { unmount } = render(
      <ProfileModal
        currentUser={currentUser}
        onClose={onClose}
        onUpdateUser={onUpdateUser}
        onPreviewTheme={onPreviewTheme}
        apiUrl="http://api.test"
      />
    );

    fireEvent.change(screen.getByLabelText('Unique username'), {
      target: { value: 'Unsaved name' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Midnight OLED' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onUpdateUser).not.toHaveBeenCalled();
    expect(onPreviewTheme).toHaveBeenLastCalledWith('dark');

    unmount();
    onClose.mockClear();
    render(
      <ProfileModal
        currentUser={currentUser}
        onClose={onClose}
        onUpdateUser={onUpdateUser}
        onPreviewTheme={onPreviewTheme}
        apiUrl="http://api.test"
      />
    );
    fireEvent.change(screen.getByLabelText('Unique username'), {
      target: { value: 'Alice Updated' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Save Profile' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Profile saved successfully.');
    });
    expect(onUpdateUser).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'Alice Updated' })
    );
  });
});
