import { ReactElement } from 'react'
import { Outlet } from 'react-router-dom'
import { Sidebar } from './Sidebar'

export function AppLayout(): ReactElement {
  return (
    <div className="app-shell app">
      <Sidebar />
      <main className="main-viewport stage" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  )
}
