// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import App from './App'

describe('Renderer: App and Navigation Shell', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  afterEach(() => {
    cleanup()
  })

  it('renders New Orbit in the sidebar and shows empty Orbit state when no workspaces exist', () => {
    render(<App />)

    expect(screen.queryByRole('link', { name: 'Home' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Knowledge Bases' })).toBeNull()
    expect(screen.getByTestId('sidebar-new-orbit-btn')).toBeTruthy()
    expect(
      screen.getByRole('heading', { level: 1, name: /no active orbit workspaces/i })
    ).toBeTruthy()
  })

  it('navigates across Activity and Settings via the sidebar and updates active status', () => {
    render(<App />)

    const newOrbitBtn = screen.getByTestId('sidebar-new-orbit-btn')
    const activityLink = screen.getByRole('link', { name: 'Activity' })
    const settingsLink = screen.getByRole('link', { name: 'Settings' })

    expect(newOrbitBtn.textContent).toContain('New Orbit')

    // Navigate to Activity
    fireEvent.click(activityLink)
    expect(screen.getByRole('heading', { level: 1, name: /activity/i })).toBeTruthy()
    expect(
      screen.getByText(/keep track of work and activity across your workspace\./i)
    ).toBeTruthy()
    expect(activityLink.className).toContain('active')

    // Navigate to Settings
    fireEvent.click(settingsLink)
    expect(screen.getByRole('heading', { level: 1, name: /settings/i })).toBeTruthy()
    expect(screen.getByText(/manage local ai, providers, diagnostics, and privacy\./i)).toBeTruthy()
    expect(settingsLink.className).toContain('active')
    expect(activityLink.className).not.toContain('active')

    // Clicking New Orbit opens the Create New Orbit modal
    fireEvent.click(newOrbitBtn)
    expect(screen.getByTestId('create-kb-modal')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: /create new orbit/i })).toBeTruthy()
    expect(screen.getByTestId('btn-submit-create-kb').textContent).toContain('Create New Orbit')
    expect((screen.getByTestId('checkbox-create-without-kb') as HTMLInputElement).checked).toBe(
      false
    )
  })

  it('redirects unknown routes to the default workspace view', () => {
    window.location.hash = '#/unknown-route-that-does-not-exist'
    render(<App />)

    expect(
      screen.getByRole('heading', { level: 1, name: /no active orbit workspaces/i })
    ).toBeTruthy()
  })
})
