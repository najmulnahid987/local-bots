import { ReactElement, useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { NavLink, Link, useNavigate, useLocation } from 'react-router-dom'
import {
  MoreHorizontal,
  LayoutDashboard,
  Activity,
  Settings,
  Edit3,
  Archive,
  ArchiveRestore,
  Trash2,
  Search,
  FolderOpen,
  X
} from 'lucide-react'
import { useKnowledgeBases } from '../../contexts/KnowledgeBaseContext'
import { EditKnowledgeBaseModal } from '../kb/EditKnowledgeBaseModal'
import { ArchiveKnowledgeBaseDialog } from '../kb/ArchiveKnowledgeBaseDialog'
import { DeleteKnowledgeBaseModal } from '../kb/DeleteKnowledgeBaseModal'
import { CreateKnowledgeBaseModal } from '../kb/CreateKnowledgeBaseModal'
import type { KnowledgeBaseDto } from '../../../../shared/knowledge-bases'

interface RecentMenuPosition {
  readonly top: number
  readonly left: number
}

const RECENT_MENU_WIDTH = 168
const ESTIMATED_RECENT_MENU_HEIGHT = 236

export function Sidebar(): ReactElement {
  const { knowledgeBases, activeKnowledgeBase, selectKnowledgeBase, unarchiveKnowledgeBase } =
    useKnowledgeBases()
  const [openRecentMenuId, setOpenRecentMenuId] = useState<string | null>(null)
  const [menuPosition, setMenuPosition] = useState<RecentMenuPosition>({ top: 0, left: 0 })
  const [isCreateOrbitOpen, setIsCreateOrbitOpen] = useState<boolean>(false)
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false)
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0)
  const [editingKb, setEditingKb] = useState<KnowledgeBaseDto | null>(null)
  const [archivingKb, setArchivingKb] = useState<KnowledgeBaseDto | null>(null)
  const [deletingKb, setDeletingKb] = useState<KnowledgeBaseDto | null>(null)
  const recentTriggerRef = useRef<HTMLDivElement | null>(null)
  const recentDropdownRef = useRef<HTMLDivElement | null>(null)
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem('orbit_sidebar_collapsed')
      if (stored !== null) return stored === 'true'
      return typeof window !== 'undefined' && window.innerWidth <= 640
    } catch {
      return false
    }
  })

  const navigate = useNavigate()
  const location = useLocation()

  // Non-archived Knowledge Bases listed one by one in Recents; archived ones in Archive
  const activeKbs = knowledgeBases.filter((kb) => kb.archivedAt === null)
  const archivedKbs = knowledgeBases.filter((kb) => kb.archivedAt !== null)

  // Toggle collapse and save preference
  const toggleCollapse = (): void => {
    setOpenRecentMenuId(null)
    setIsCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem('orbit_sidebar_collapsed', String(next))
      } catch {
        // Ignore storage write issues
      }
      return next
    })
  }

  // Handle search action
  const handleSearch = (): void => {
    setSearchQuery('')
    setHighlightedIndex(0)
    setIsSearchOpen(true)
  }

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const filteredSearchProjects = [
    ...activeKbs.filter(
      (kb) =>
        !normalizedQuery ||
        kb.name.toLowerCase().includes(normalizedQuery) ||
        kb.description.toLowerCase().includes(normalizedQuery)
    ),
    ...archivedKbs.filter(
      (kb) =>
        normalizedQuery.length > 0 &&
        (kb.name.toLowerCase().includes(normalizedQuery) ||
          kb.description.toLowerCase().includes(normalizedQuery))
    )
  ]

  const handleOpenSearchedProject = (kb: KnowledgeBaseDto): void => {
    setIsSearchOpen(false)
    setSearchQuery('')
    if (kb.archivedAt === null) {
      selectKnowledgeBase(kb.id)
      navigate(`/knowledge-bases/${kb.id}/canvas`)
    } else {
      navigate('/knowledge-bases')
    }
  }

  // Responsive narrow window collapsing
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mql = window.matchMedia('(max-width: 640px)')
    const handler = (e: MediaQueryListEvent): void => {
      setIsCollapsed(e.matches)
    }
    mql.addEventListener('change', handler)
    return () => mql.removeEventListener('change', handler)
  }, [])

  // Close recent workspace menu on outside click, Escape, scroll, or resize
  useEffect(() => {
    if (!openRecentMenuId) return

    const handleMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node
      const clickedTrigger = recentTriggerRef.current?.contains(target) ?? false
      const clickedMenu = recentDropdownRef.current?.contains(target) ?? false
      if (!clickedTrigger && !clickedMenu) {
        setOpenRecentMenuId(null)
      }
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpenRecentMenuId(null)
      }
    }

    const handleResize = (): void => {
      setOpenRecentMenuId(null)
    }

    const handleScroll = (event: Event): void => {
      const target = event.target as Node | null
      if (recentDropdownRef.current && target && recentDropdownRef.current.contains(target)) {
        return
      }
      setOpenRecentMenuId(null)
    }

    document.addEventListener('mousedown', handleMouseDown)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', handleResize)
    window.addEventListener('scroll', handleScroll, true)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('scroll', handleScroll, true)
    }
  }, [openRecentMenuId])

  const openRecentKb = openRecentMenuId
    ? (activeKbs.find((kb) => kb.id === openRecentMenuId) ?? null)
    : null

  const handleToggleRecentMenu = (kbId: string, buttonEl: HTMLButtonElement): void => {
    if (openRecentMenuId === kbId) {
      setOpenRecentMenuId(null)
      return
    }

    const rect = buttonEl.getBoundingClientRect()
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1024
    const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 768
    const left = Math.max(
      8,
      Math.min(rect.right - RECENT_MENU_WIDTH, viewportWidth - RECENT_MENU_WIDTH - 8)
    )
    const fitsBelow = rect.bottom + 4 + ESTIMATED_RECENT_MENU_HEIGHT <= viewportHeight - 8
    const top = fitsBelow
      ? rect.bottom + 4
      : Math.max(8, rect.top - ESTIMATED_RECENT_MENU_HEIGHT - 4)

    setMenuPosition({ top, left })
    setOpenRecentMenuId(kbId)
  }

  const handleOpenWorkspaceRoute = (
    kbId: string,
    tab: 'canvas' | 'overview' | 'activity' | 'settings'
  ): void => {
    setOpenRecentMenuId(null)
    selectKnowledgeBase(kbId)
    navigate(`/knowledge-bases/${kbId}/${tab}`)
  }

  return (
    <>
      {/* Hidden Lucide icon paths & Orbit logo definition */}
      <svg
        width="0"
        height="0"
        style={{ position: 'absolute' }}
        aria-hidden="true"
        focusable="false"
      >
        <symbol id="i-panel" viewBox="0 0 24 24">
          <rect width="18" height="18" x="3" y="3" rx="2" />
          <path d="M9 3v18" />
        </symbol>
        <symbol id="i-search" viewBox="0 0 24 24">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </symbol>
        <symbol id="i-new" viewBox="0 0 24 24">
          <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
          <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" />
        </symbol>
        <symbol id="i-activity" viewBox="0 0 24 24">
          <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
        </symbol>
        <symbol id="i-settings" viewBox="0 0 24 24">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
          <circle cx="12" cy="12" r="3" />
        </symbol>
        <defs>
          <g id="logo-art">
            <path
              className="logo-ink"
              fillRule="evenodd"
              d="M189.5 416.5C188.4 416.3 184.0 415.7 179.7 415.2C123.1 408.8 69.6 378.1 37.5 333.4C35.8 331.1 33.8 328.3 32.9 327.1C20.4 309.9 8.5 280.8 4.2 257.0C3.1 251.0 1.5 239.3 1.2 234.2C1.1 232.7 0.7 230.6 0.5 229.4C-0.2 226.2 -0.2 216.6 0.6 211.0C1.0 208.5 1.5 204.4 1.8 201.8C2.8 193.9 3.0 192.7 7.2 175.3C8.7 169.2 11.8 160.0 15.7 150.2C19.6 140.3 29.5 123.0 32.1 121.4C35.3 119.4 36.5 120.1 46.7 130.7C55.7 140.0 55.9 140.5 53.2 145.7C52.6 146.9 50.9 150.2 49.5 153.0C29.4 191.8 27.5 238.6 44.3 281.0C66.2 336.1 118.6 375.9 180.7 384.3C258.5 394.9 334.9 351.7 365.1 280.0C380.0 244.6 381.5 207.8 369.6 169.7C360.3 139.6 336.6 106.2 312.4 88.8C310.4 87.4 307.8 85.4 306.6 84.4C288.8 70.2 257.4 57.9 229.0 54.0C210.5 51.5 192.2 52.4 170.5 57.0C163.1 58.6 162.1 58.3 159.8 54.7C159.1 53.5 157.4 50.9 156.0 48.7C148.9 37.8 148.3 36.8 148.3 35.2C148.3 32.1 149.7 31.2 157.3 29.2C196.6 18.5 239.4 20.5 278.3 34.8C290.4 39.3 296.1 41.9 307.8 48.3C362.3 77.9 401.2 135.4 408.1 196.3C408.4 198.8 408.8 202.4 409.1 204.3C409.6 208.9 409.6 228.8 409.1 234.0C406.5 257.2 403.3 271.0 396.1 288.7C375.2 340.2 333.5 381.2 281.0 401.8C261.4 409.5 244.4 413.6 223.6 415.8C221.0 416.1 218.3 416.5 217.6 416.7C215.9 417.2 192.0 417.0 189.5 416.5ZM830.8 391.6C821.7 390.8 811.2 388.6 802.5 385.9C783.4 380.0 763.9 368.5 748.4 354.3C745.6 351.7 745.0 351.3 744.3 351.7C743.8 352.0 743.3 362.9 743.4 375.0C743.5 384.4 743.4 384.7 741.3 386.5C739.4 388.1 739.8 388.0 704.8 387.9C667.7 387.8 670.6 388.0 668.7 385.3C667.9 384.1 667.8 348.1 668.7 236.8C668.8 213.4 669.1 170.0 669.3 140.5C669.5 111.0 669.8 74.7 670.0 59.8C670.2 45.0 670.4 26.6 670.5 19.0C670.6 3.4 670.4 4.1 673.3 1.5C674.8 0.0 674.8 0.0 710.3 0.0C745.8 0.0 745.8 0.0 746.5 1.1C748.6 4.3 748.4 -0.6 748.1 50.0C747.7 121.7 747.7 142.3 748.3 142.7C748.9 143.0 749.7 142.6 752.8 139.9C770.9 124.3 793.8 112.6 818.0 106.5C844.2 99.9 879.2 101.4 907.2 110.4C919.0 114.1 937.3 122.7 945.4 128.2C959.9 138.0 973.9 150.6 979.6 158.8C980.7 160.5 983.1 163.9 984.8 166.3C995.3 181.5 1002.2 200.2 1005.3 222.3C1006.0 226.8 1006.6 243.8 1006.3 248.1C1005.2 262.9 1004.4 269.3 1002.2 278.2C996.4 302.1 985.3 322.4 967.9 341.1C934.8 376.5 880.8 396.5 830.8 391.6ZM1280.2 389.6C1226.9 388.2 1184.5 357.4 1173.0 311.8C1169.9 299.5 1169.9 299.1 1170.2 234.8C1170.3 202.8 1170.5 163.6 1170.5 147.8C1170.6 132.1 1170.7 109.0 1170.9 96.5C1171.1 84.0 1171.4 66.2 1171.5 56.8C1171.7 38.1 1171.8 37.9 1173.6 36.2C1175.5 34.6 1174.3 34.6 1210.3 34.7C1242.8 34.8 1242.8 34.8 1244.3 35.7C1247.6 37.5 1247.4 35.1 1247.3 71.1C1247.2 101.4 1247.2 102.6 1247.8 103.3C1248.4 104.0 1248.6 104.0 1289.2 104.1C1335.3 104.2 1331.0 103.9 1332.5 106.9C1333.4 108.7 1333.6 160.3 1332.6 162.4C1331.1 165.7 1334.4 165.5 1288.6 165.7C1247.6 165.8 1247.6 165.8 1247.0 166.6C1246.4 167.4 1246.3 168.5 1246.3 201.1C1246.1 287.0 1246.1 283.8 1246.8 287.5C1250.8 309.2 1265.7 324.4 1288.7 330.2C1297.3 332.4 1301.4 332.7 1316.3 332.8C1331.3 332.8 1330.7 332.7 1332.8 335.6C1334.0 337.3 1334.0 337.3 1334.0 361.0C1334.0 392.8 1336.9 389.6 1308.0 389.7C1296.9 389.8 1284.4 389.7 1280.2 389.6ZM1054.7 388.0C1046.1 387.8 1045.5 387.7 1044.3 385.3C1043.6 383.9 1043.6 383.9 1043.8 302.2C1043.9 257.3 1044.1 220.5 1044.2 220.4C1044.2 220.3 1044.4 196.0 1044.5 166.5C1044.7 106.4 1044.5 111.1 1047.1 109.2C1048.7 108.0 1114.3 108.1 1116.0 109.3C1118.6 111.2 1118.7 112.6 1118.0 146.2C1117.8 155.5 1117.5 212.8 1117.4 273.5C1117.1 383.9 1117.1 383.9 1116.3 385.3C1114.7 388.1 1116.8 387.9 1087.8 388.1C1073.7 388.1 1058.8 388.1 1054.7 388.0ZM440.5 387.5C437.2 386.1 437.2 385.9 437.4 365.5C437.6 356.2 437.7 327.0 437.7 300.7C437.8 227.1 437.9 223.9 442.2 207.3C456.9 150.7 511.0 109.8 578.5 104.1C591.4 103.1 634.7 103.8 637.0 105.2C639.7 106.8 639.5 104.5 639.6 133.4C639.7 164.2 639.8 163.5 636.3 165.3C634.7 166.0 634.7 166.0 621.6 165.6C594.2 164.8 580.7 165.9 567.5 169.8C535.4 179.5 514.6 202.4 512.0 230.7C511.8 233.2 511.7 260.5 511.7 308.9C511.7 393.1 512.0 385.3 509.1 387.1C507.5 388.0 442.6 388.5 440.5 387.5ZM843.0 334.3C886.0 331.3 921.7 300.8 929.7 260.2C933.6 240.2 928.8 216.4 917.5 200.3C877.4 143.2 785.6 151.6 752.2 215.4C736.9 244.7 742.1 280.4 765.4 304.9C785.0 325.5 813.6 336.4 843.0 334.3ZM198.0 316.8C197.5 316.7 195.4 316.4 193.2 316.1C148.8 310.3 113.6 274.9 109.2 231.7C108.3 222.9 108.3 221.3 108.8 215.1C110.7 193.3 115.9 180.0 129.9 161.5C135.1 154.5 146.6 144.8 156.4 139.0C176.9 127.0 203.2 122.7 227.6 127.4C273.1 136.0 305.7 173.5 306.9 218.2C308.1 262.9 276.4 303.0 231.0 314.3C222.7 316.4 203.8 317.8 198.0 316.8Z"
            />
            <path
              className="logo-red"
              fill="#dc0005"
              d="M96.0 126.3C63.3 124.0 45.2 87.1 63.3 59.8C84.6 27.7 135.7 36.7 144.0 74.2C149.4 98.6 130.2 124.3 105.2 126.2C103.7 126.3 101.8 126.4 101.0 126.5C100.2 126.5 97.9 126.5 96.0 126.3ZM1074.4 91.8C1059.9 89.2 1047.9 78.3 1044.1 64.1C1042.8 59.6 1042.8 49.1 1043.9 44.9C1049.9 23.4 1070.9 11.3 1092.6 16.9C1118.1 23.5 1129.1 53.2 1114.2 75.3C1105.8 87.8 1089.5 94.6 1074.4 91.8Z"
            />
          </g>
        </defs>
      </svg>

      <aside
        className={`sidebar app-sidebar ${isCollapsed ? 'is-collapsed' : ''}`}
        id="sidebar"
        aria-label="Orbit sidebar"
      >
        {/* Header */}
        <header className="sb-header">
          <Link to="/knowledge-bases" className="brand" aria-label="Orbit Knowledge Bases">
            <svg
              viewBox="0 0 1334 417"
              role="img"
              aria-label="Orbit"
              shapeRendering="geometricPrecision"
            >
              <use href="#logo-art" />
            </svg>
          </Link>
          <div className="sb-actions">
            <button
              className="icon-btn"
              id="toggle"
              type="button"
              aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!isCollapsed}
              title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              onClick={toggleCollapse}
            >
              <svg className="icon icon--panel" aria-hidden="true">
                <use href="#i-panel" />
              </svg>
            </button>
            <button
              className="icon-btn"
              id="search"
              type="button"
              aria-label="Search"
              title="Search"
              onClick={handleSearch}
            >
              <svg className="icon" aria-hidden="true">
                <use href="#i-search" />
              </svg>
            </button>
          </div>
        </header>

        {/* Primary Navigation */}
        <nav className="sb-nav sidebar-nav" aria-label="Main Navigation">
          <button
            type="button"
            className="nav-item nav-link"
            aria-label="New Orbit"
            title={isCollapsed ? 'New Orbit' : undefined}
            data-type="nav"
            data-id="new-orbit"
            data-label="New Orbit"
            data-testid="sidebar-new-orbit-btn"
            onClick={() => setIsCreateOrbitOpen(true)}
          >
            <svg className="icon nav-icon" aria-hidden="true">
              <use href="#i-new" />
            </svg>
            <span className="label nav-label">New Orbit</span>
          </button>

          <NavLink
            to="/activity"
            className={({ isActive }) => `nav-item nav-link ${isActive ? 'active' : ''}`}
            aria-label="Activity"
            aria-current={location.pathname === '/activity' ? 'page' : undefined}
            title={isCollapsed ? 'Activity' : undefined}
            data-type="nav"
            data-id="activity"
            data-label="Activity"
          >
            <svg className="icon nav-icon" aria-hidden="true">
              <use href="#i-activity" />
            </svg>
            <span className="label nav-label">Activity</span>
          </NavLink>

          <NavLink
            to="/settings"
            className={({ isActive }) => `nav-item nav-link ${isActive ? 'active' : ''}`}
            aria-label="Settings"
            aria-current={location.pathname === '/settings' ? 'page' : undefined}
            title={isCollapsed ? 'Settings' : undefined}
            data-type="nav"
            data-id="settings"
            data-label="Settings"
          >
            <svg className="icon nav-icon" aria-hidden="true">
              <use href="#i-settings" />
            </svg>
            <span className="label nav-label">Settings</span>
          </NavLink>
        </nav>

        {/* Archive Section: Archived Knowledge Bases listed above Recents */}
        {archivedKbs.length > 0 && (
          <section
            className="sidebar-archive"
            aria-labelledby="archive-label"
            data-testid="sidebar-archive-section"
          >
            <h2 className="section-label" id="archive-label">
              Archive
            </h2>
            <ul className="archive-list" id="archive-list">
              {archivedKbs.map((kb) => (
                <li key={kb.id} className="archive-row">
                  <button
                    type="button"
                    className="recent archive-item"
                    data-testid={`sidebar-archive-kb-${kb.id}`}
                    title={`${kb.name} (Archived)`}
                    onClick={() => navigate('/knowledge-bases')}
                  >
                    <span className="label">{kb.name}</span>
                  </button>
                  <button
                    type="button"
                    className="archive-restore-btn"
                    aria-label={`Restore ${kb.name}`}
                    title={`Restore ${kb.name}`}
                    data-testid={`sidebar-archive-restore-${kb.id}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      void unarchiveKnowledgeBase(kb.id)
                    }}
                  >
                    <ArchiveRestore size={13} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Recents Section: All non-archived Knowledge Bases listed one by one */}
        <section className="recents" aria-labelledby="recents-label">
          <h2 className="section-label" id="recents-label">
            Recents
          </h2>
          <ul className="recent-list" id="recent-list">
            {activeKbs.length === 0 ? (
              <li className="recent-empty">
                <span
                  className="label"
                  style={{
                    padding: '6px 11px',
                    color: 'var(--muted)',
                    fontSize: '12px',
                    display: 'block'
                  }}
                >
                  No recents
                </span>
              </li>
            ) : (
              activeKbs.map((kb) => {
                const isCurrent = activeKnowledgeBase?.id === kb.id
                const isMenuOpen = openRecentMenuId === kb.id
                return (
                  <li key={kb.id} className={`recent-row ${isMenuOpen ? 'is-menu-open' : ''}`}>
                    <button
                      type="button"
                      className={`recent ${isCurrent ? 'active' : ''}`}
                      data-type="recent"
                      data-id={kb.id}
                      data-testid={`sidebar-recent-kb-${kb.id}`}
                      title={kb.name}
                      aria-current={isCurrent ? 'true' : undefined}
                      onClick={() => handleOpenWorkspaceRoute(kb.id, 'canvas')}
                    >
                      <span className="label">{kb.name}</span>
                    </button>

                    <div className="recent-actions" ref={isMenuOpen ? recentTriggerRef : undefined}>
                      <button
                        type="button"
                        className="recent-menu-btn"
                        aria-label={`More options for ${kb.name}`}
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        title="Workspace options"
                        data-testid={`sidebar-recent-menu-btn-${kb.id}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          handleToggleRecentMenu(kb.id, e.currentTarget)
                        }}
                      >
                        <MoreHorizontal size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                )
              })
            )}
          </ul>
        </section>

        {/* User Section */}
        <div className="sb-user">
          <div className="sb-user__row" title="example@gmail.com">
            <span className="sb-user__avatar" aria-hidden="true">
              E
            </span>
            <span className="label">example@gmail.com</span>
          </div>
        </div>
      </aside>

      {openRecentKb &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={recentDropdownRef}
            className="orbit-recent-menu"
            role="menu"
            aria-label={`${openRecentKb.name} workspace menu`}
            data-testid={`sidebar-recent-menu-${openRecentKb.id}`}
            style={{
              top: `${menuPosition.top}px`,
              left: `${menuPosition.left}px`
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              className="orbit-recent-menu-item"
              data-testid={`sidebar-recent-nav-overview-${openRecentKb.id}`}
              onClick={() => handleOpenWorkspaceRoute(openRecentKb.id, 'overview')}
            >
              <LayoutDashboard size={13} aria-hidden="true" />
              <span>Overview</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="orbit-recent-menu-item"
              data-testid={`sidebar-recent-nav-activity-${openRecentKb.id}`}
              onClick={() => handleOpenWorkspaceRoute(openRecentKb.id, 'activity')}
            >
              <Activity size={13} aria-hidden="true" />
              <span>Activity</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="orbit-recent-menu-item"
              data-testid={`sidebar-recent-nav-settings-${openRecentKb.id}`}
              onClick={() => handleOpenWorkspaceRoute(openRecentKb.id, 'settings')}
            >
              <Settings size={13} aria-hidden="true" />
              <span>Settings</span>
            </button>

            <div className="orbit-recent-menu-divider" role="separator" />

            <button
              type="button"
              role="menuitem"
              className="orbit-recent-menu-item"
              data-testid={`sidebar-recent-action-edit-${openRecentKb.id}`}
              onClick={() => {
                setOpenRecentMenuId(null)
                setEditingKb(openRecentKb)
              }}
            >
              <Edit3 size={13} aria-hidden="true" />
              <span>Edit</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="orbit-recent-menu-item"
              data-testid={`sidebar-recent-action-archive-${openRecentKb.id}`}
              onClick={() => {
                setOpenRecentMenuId(null)
                setArchivingKb(openRecentKb)
              }}
            >
              <Archive size={13} aria-hidden="true" />
              <span>Archive</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="orbit-recent-menu-item is-danger"
              data-testid={`sidebar-recent-action-delete-${openRecentKb.id}`}
              onClick={() => {
                setOpenRecentMenuId(null)
                setDeletingKb(openRecentKb)
              }}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>Delete</span>
            </button>
          </div>,
          document.body
        )}

      {isCreateOrbitOpen && (
        <CreateKnowledgeBaseModal
          isOpen={true}
          onClose={() => setIsCreateOrbitOpen(false)}
          onSuccess={(created, options) => {
            selectKnowledgeBase(created.id)
            navigate(
              options.withoutKnowledgeBase
                ? `/knowledge-bases/${created.id}/canvas`
                : `/knowledge-bases/${created.id}/overview`
            )
          }}
        />
      )}

      {editingKb && (
        <EditKnowledgeBaseModal
          key={editingKb.id}
          isOpen={true}
          knowledgeBase={editingKb}
          onClose={() => setEditingKb(null)}
        />
      )}

      {archivingKb && (
        <ArchiveKnowledgeBaseDialog
          key={archivingKb.id}
          isOpen={true}
          knowledgeBase={archivingKb}
          isActiveWorkspace={activeKnowledgeBase?.id === archivingKb.id}
          onClose={() => setArchivingKb(null)}
          onSuccess={(archived) => {
            if (location.pathname.startsWith(`/knowledge-bases/${archived.id}`)) {
              navigate('/knowledge-bases', {
                replace: true,
                state: {
                  archivedNotice: `Knowledge Base "${archived.name}" has been archived.`
                }
              })
            }
          }}
        />
      )}

      {isSearchOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsSearchOpen(false)
          }}
          data-testid="project-search-modal-backdrop"
        >
          <div
            className="modal-dialog project-search-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Search projects"
            data-testid="project-search-modal"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                setIsSearchOpen(false)
              } else if (e.key === 'ArrowDown' && filteredSearchProjects.length > 0) {
                e.preventDefault()
                setHighlightedIndex((prev) => (prev + 1) % filteredSearchProjects.length)
              } else if (e.key === 'ArrowUp' && filteredSearchProjects.length > 0) {
                e.preventDefault()
                setHighlightedIndex(
                  (prev) =>
                    (prev - 1 + filteredSearchProjects.length) % filteredSearchProjects.length
                )
              } else if (e.key === 'Enter' && filteredSearchProjects[highlightedIndex]) {
                e.preventDefault()
                handleOpenSearchedProject(filteredSearchProjects[highlightedIndex])
              }
            }}
          >
            <div className="project-search-input-row">
              <Search size={16} className="project-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="project-search-input"
                placeholder="Search projects by name or description..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  setHighlightedIndex(0)
                }}
                autoFocus
                data-testid="project-search-input"
              />
              <button
                type="button"
                className="modal-close-button"
                onClick={() => setIsSearchOpen(false)}
                aria-label="Close project search"
                data-testid="close-project-search-btn"
              >
                <X size={16} />
              </button>
            </div>

            <div className="project-search-results" role="listbox" aria-label="Matching projects">
              {filteredSearchProjects.length === 0 ? (
                <div className="project-search-empty" data-testid="project-search-empty">
                  No matching projects found.
                </div>
              ) : (
                filteredSearchProjects.map((kb, idx) => (
                  <button
                    key={kb.id}
                    type="button"
                    role="option"
                    aria-selected={idx === highlightedIndex}
                    className={`project-search-item ${idx === highlightedIndex ? 'is-highlighted' : ''}`}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={() => handleOpenSearchedProject(kb)}
                    data-testid={`project-search-item-${kb.id}`}
                  >
                    <FolderOpen size={15} className="project-search-item-icon" aria-hidden="true" />
                    <span className="project-search-item-copy">
                      <strong>{kb.name}</strong>
                      {kb.description && <small>{kb.description}</small>}
                    </span>
                    {kb.archivedAt !== null && (
                      <span className="status-badge status-badge-neutral">Archived</span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {deletingKb && (
        <DeleteKnowledgeBaseModal
          key={deletingKb.id}
          isOpen={true}
          knowledgeBase={deletingKb}
          onClose={() => setDeletingKb(null)}
          onSuccess={() => {
            if (location.pathname.startsWith(`/knowledge-bases/${deletingKb.id}`)) {
              navigate('/knowledge-bases', { replace: true })
            }
          }}
        />
      )}
    </>
  )
}
