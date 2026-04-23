# Notes Taking Application - Requirements Document

## Project Overview
A flexible, offline-first notes application built with vanilla JavaScript that supports both personal and collaborative use cases. The app stores notes locally for instant access and optionally syncs to the cloud for backup and cross-device access.

---

## Technology Stack Recommendations

### Frontend
- **Language:** Vanilla JavaScript (ES6+), HTML5, CSS3
- **Rich Text Editor:** Quill.js (lightweight, feature-rich, no dependencies)
- **Markdown Support:** Marked.js (for rendering) + CodeMirror (for editing)
- **Local Storage:** IndexedDB (superior to localStorage for larger datasets)
- **UI Framework:** Tailwind CSS or CSS Grid/Flexbox (for styling)

### Local Storage
- **Primary:** IndexedDB
  - Supports large note objects
  - Async API for better performance
  - Supports transactions and indexing
  - ~50MB+ storage quota per domain

### Cloud Storage (Optional Feature)
- **Recommended:** Firebase (Firestore + Authentication + Cloud Storage)
  - Pros: Free tier, real-time sync, built-in auth, minimal backend setup
  - Cons: Vendor lock-in, can get expensive at scale
  
- **Alternative:** Supabase (PostgreSQL + Auth)
  - Pros: Open source, SQL-based, more control, cheaper at scale
  - Cons: More setup required

### Deployment
- **Frontend Hosting:** Netlify, Vercel, or GitHub Pages
- **Database:** Cloud provider's managed service
- **CDN:** Built-in with hosting provider

---

## Core Features

### 1. Note Management
- **Create Notes**
  - Quick new note button with auto-focus on content
  - Optional title field (defaults to timestamp or "Untitled")
  - Auto-save as user types
  
- **Edit Notes**
  - Rich text editor with formatting toolbar
  - Markdown preview mode
  - Auto-save on content changes
  - Undo/Redo functionality
  
- **Delete Notes**
  - Move to trash instead of permanent delete
  - Recover notes from trash (within 30 days)
  - Empty trash permanently

### 2. Note Organization
- **Folders/Collections**
  - Create custom folders/collections
  - Nested folder structure (2-3 levels deep)
  - Drag-and-drop notes between folders
  
- **Tags/Labels**
  - Add multiple tags to each note
  - Tag autocomplete based on existing tags
  - Filter notes by tag
  
- **Favorites**
  - Star/favorite notes for quick access
  - Dedicated favorites view

### 3. Rich Text Editing
- **Formatting Options:**
  - Bold, Italic, Underline, Strikethrough
  - Headers (H1-H6)
  - Bullet lists, Numbered lists
  - Links, Quotes, Code blocks
  - Inline code
  
- **Editor Features:**
  - WYSIWYG editing with Quill.js
  - Markdown mode toggle for power users
  - Character/word count
  - Reading time estimate

### 4. Search & Filter
- **Search Functionality**
  - Search by note title
  - Full-text search in note content
  - Real-time search results
  - Highlight matching terms
  
- **Filtering Options**
  - Filter by folder
  - Filter by tag(s)
  - Filter by date range
  - Combine multiple filters
  
- **Sorting**
  - Sort by date created
  - Sort by date modified
  - Sort by title (A-Z)
  - Sort by favorites

### 5. User Interface

#### Layout
- **Sidebar Navigation**
  - Folders tree view
  - Tags list with note count
  - Favorites section
  - Trash
  
- **Main Content Area**
  - Note editor (center)
  - Note metadata (sidebar: created date, modified date, tags)
  - Preview/Edit mode toggle
  
- **Top Bar**
  - Search bar
  - Filter controls
  - Settings icon
  - Note action menu (duplicate, share, delete)

#### Responsive Design
- Desktop-first design
- Tablet-friendly sidebar (collapsible)
- Mobile support (single-column layout)
- Dark/Light theme toggle

### 6. Local Storage (IndexedDB)
- **Note Schema:**
  ```
  {
    id: UUID,
    title: string,
    content: string (HTML from Quill),
    contentMarkdown: string (optional),
    folder: string (folder ID),
    tags: string[],
    isFavorite: boolean,
    createdAt: timestamp,
    modifiedAt: timestamp,
    deletedAt: timestamp (null if not deleted),
    isDeleted: boolean,
    syncStatus: 'synced' | 'pending' | 'failed',
    lastSyncedAt: timestamp,
    deviceId: string (for conflict resolution)
  }
  ```

- **Operations:**
  - CRUD operations for notes
  - Bulk operations (delete, move, tag)
  - Full-text indexing for search
  - Automatic cleanup of old deleted notes (30-day retention)

### 7. Cloud Sync (Optional)
- **Sync Mechanism**
  - Changes queue locally
  - Sync when online (check navigator.onLine)
  - Conflict resolution strategy:
    - Last-write-wins for simplicity
    - Store device ID to identify source of changes
  
- **Features**
  - Manual sync button
  - Sync status indicator
  - Offline indicator with pending changes count
  - Auto-sync when connection restored

- **Authentication (Firebase/Supabase)**
  - Email/password signup
  - Google OAuth (optional)
  - Anonymous mode for local-only use

---

## Technical Specifications

### File Structure
```
notes-app/
├── index.html
├── css/
│   ├── styles.css
│   ├── editor.css
│   └── responsive.css
├── js/
│   ├── main.js (initialization)
│   ├── db.js (IndexedDB operations)
│   ├── ui.js (DOM manipulation, rendering)
│   ├── editor.js (rich text editor setup)
│   ├── search.js (search and filter)
│   ├── sync.js (cloud sync logic)
│   ├── auth.js (Firebase/Supabase auth)
│   └── utils.js (helper functions)
├── lib/
│   ├── quill.js
│   ├── marked.js
│   └── other libraries
└── assets/
    ├── icons/
    └── fonts/
```

### Dependencies (JavaScript Libraries)
- **quill** (v1.3.7+): Rich text editor
- **marked** (v4.0.0+): Markdown parser
- **firebase** (v9.0.0+): OR supabase-js for cloud
- **uuid**: UUID generation for note IDs
- **date-fns** or **day.js**: Date formatting
- **fuse.js** (optional): Advanced full-text search

### Browser Support
- Chrome 90+
- Firefox 88+
- Safari 14+
- Edge 90+
- Mobile browsers (iOS Safari, Chrome Mobile)

---

## User Workflows

### Workflow 1: Create & Edit a Note (Local Only)
1. User clicks "New Note"
2. Note opens in editor with auto-focus
3. User types title and content
4. Content auto-saves to IndexedDB every 2 seconds
5. User can see save status indicator
6. User adds tags and assigns to folder

### Workflow 2: Search & Filter Notes
1. User types in search bar
2. Results filter in real-time
3. User can refine with folder/tag filters
4. User clicks note to open and edit
5. Previous search state restored on back

### Workflow 3: Sync to Cloud (Optional)
1. User authenticates with email/Google
2. Local notes appear with "pending sync" status
3. App syncs notes automatically when online
4. User can manually trigger sync
5. Sync status shows in UI (green checkmark = synced)

### Workflow 4: Delete & Recover
1. User deletes note
2. Note moves to Trash (soft delete)
3. User can browse Trash folder
4. User can restore from Trash (within 30 days)
5. Permanent delete option available

---

## Performance Requirements
- **Note Load:** < 500ms for 1000 notes
- **Search:** Real-time, < 100ms for results
- **Sync:** < 2 seconds per note to cloud
- **Auto-save:** Every 2-3 seconds (debounced)
- **Bundle Size:** < 500KB (gzipped, including dependencies)

---

## Data Security & Privacy
- **Local Storage:** Notes stored in browser (IndexedDB) with no encryption (user responsibility)
- **Cloud Sync:** 
  - HTTPS encryption in transit
  - Firebase/Supabase handles encryption at rest
  - User authentication required for sync
  - Users can opt out of cloud sync entirely

- **No Backend Processing:** No server-side processing of note content

---

## Future Enhancements (Phase 2+)
- Real-time collaboration (multiple users editing simultaneously)
- Note sharing (public/private links)
- Mobile apps (React Native or Flutter)
- Plugins/Extensions API
- AI features (summarization, tagging, search)
- Export to PDF, Markdown, Word
- Note templates
- Encrypted storage option
- End-to-end encryption for cloud sync

---

## Success Criteria
1. ✅ All notes persist locally in IndexedDB
2. ✅ Rich text editing works smoothly
3. ✅ Search returns results in < 100ms
4. ✅ Folders and tags organize notes effectively
5. ✅ Cloud sync (optional) works without data loss
6. ✅ App works offline with full functionality
7. ✅ UI is responsive and intuitive
8. ✅ No console errors or warnings

---

## Development Phases

### Phase 1: MVP (Local-Only)
**Timeline: 1-2 weeks**
- Create/Edit/Delete notes
- Basic folder organization
- Tag support
- Search functionality
- IndexedDB storage
- Clean UI with responsive design

### Phase 2: Cloud Sync (Optional)
**Timeline: 1 week**
- Firebase/Supabase integration
- Authentication
- Sync mechanism
- Conflict resolution

### Phase 3: Polish & Optimization
**Timeline: 1 week**
- Performance optimization
- Bug fixes
- Accessibility improvements
- Dark mode
- Deployment setup

---

## Questions for Clarification
1. **Collaboration:** Should multiple users be able to edit the same note simultaneously, or just share read-only access?
2. **Export:** Do you need to export notes to PDF, Markdown, or other formats?
3. **Markdown:** Should the app support both Rich Text AND Markdown editing, or one primary mode?
4. **Storage Quota:** What's your expected max storage (10 MB, 100 MB, 1 GB)?
5. **Theme:** Any color scheme or design preference for the UI?
