import type { UserAccessRole } from '../utils/workspaceAccess';

export type AppNavView =
  | 'catalog'
  | 'workbench'
  | 'sell'
  | 'intake'
  | 'labels'
  | 'bulk'
  | 'reports';

export interface ReadinessChecklistItem {
  id: string;
  title: string;
  detail: string;
  tip: string;
  roles: UserAccessRole[];
}

export interface TrainingGuideModule {
  id: string;
  title: string;
  subtitle: string;
  targetView: AppNavView;
  actionLabel: string;
  roles: UserAccessRole[];
  steps: string[];
  proTip: string;
}

export interface FaqItem {
  id: string;
  category:
    | 'Getting Started'
    | 'Live Multi-App Sync'
    | 'Roles & Access'
    | 'Scanning & Bulk Import'
    | 'Labels & Printers'
    | 'Pricing & Sell Mode';
  question: string;
  answer: string;
  roles: UserAccessRole[];
}

export const READINESS_CHECKLIST: ReadinessChecklistItem[] = [
  {
    id: 'google_account',
    title: 'Google account ready for live cloud sync',
    detail:
      'Signing in with Google saves your catalog to Firestore and unlocks instant two-device sync between counter tablets, phones, and laptops.',
    tip: 'If you are only testing offline on one device, you can skip sign-in for now and connect Google later without losing local cards.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'workspace_structure',
    title: 'Physical storage layout planned (Binder / Case / Box)',
    detail:
      'Decide simple placement codes like "Display Case A", "Binder 1", or "Show Box 2" so every newly cataloged card is easy to pull during a sale.',
    tip: 'Consistent placement names let anyone on your team locate a card in seconds when a buyer asks at the counter.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'existing_backup',
    title: 'Existing database backup (.json) or invite code on hand',
    detail:
      'Have your previous PaxMaster / CardPax .json export file ready if migrating an existing catalog, OR your Owner’s PAX-XXXX-XXXX code if joining a live shop database.',
    tip: 'You can roll in a previous .json database directly in the next step and immediately sync it to all connected devices.',
    roles: ['owner', 'co_owner'],
  },
  {
    id: 'owner_invite_code',
    title: 'Shop Owner’s Live Sync Invite Code (PAX-XXXX-XXXX)',
    detail:
      'Ask the Business Owner to open Help & Setup → Team Sync and generate an Assistant or Co-Owner sync code for your Google account.',
    tip: 'Once entered, every card you intake, label, hold, or sell updates live on the Owner’s device automatically.',
    roles: ['assistant'],
  },
  {
    id: 'pricing_strategy',
    title: 'Pricing rules & cost basis records ready',
    detail:
      'Know your shop’s standard asking-price rule (for example, TCGplayer Market +10% or rounded to the nearest $0.50) and your purchase receipts for cost basis.',
    tip: 'Cost basis and profit margins are strictly hidden from Assistant accounts so you can share counter access safely.',
    roles: ['owner', 'co_owner'],
  },
  {
    id: 'camera_lighting',
    title: 'Well-lit mat or desk for camera scanning & 3×3 grids',
    detail:
      'Overhead matte lighting minimizes holo glare when scanning singles, 3×3 binder pages, or short pan videos during bulk intake.',
    tip: 'Place sleeves flat on a dark neutral mat for the sharpest AI card recognition.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'label_printer',
    title: 'Thermal label printer or Avery sheet stock (optional)',
    detail:
      'Brother QL, DYMO LabelWriter, Zebra ZPL, Rollo/Munbyn TSPL, Phomemo, and standard Avery PDF sheets are all supported inside Label Studio.',
    tip: 'You can start with PDF export on any office printer and connect a dedicated thermal labeler anytime.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
];

export const TRAINING_MODULES: TrainingGuideModule[] = [
  {
    id: 'intake_single_bulk',
    title: 'Card Intake: Single, Multi-Tab & 3×3 Grid / Video Import',
    subtitle: 'Add new inventory fast with automatic numbering (CPX-XXXX) and AI recognition.',
    targetView: 'intake',
    actionLabel: 'Open Card Intake',
    roles: ['owner', 'co_owner', 'assistant'],
    steps: [
      'Open Intake and choose Single Card Scan, Multi-Tab Lot Entry, or Bulk Grid / Video Import.',
      'For binders or stacks, snap a 3×3 photo grid or upload a short pan video to auto-detect up to 9+ cards at once.',
      'Review detected card names, set numbers, condition (NM/LP/MP/HP/DMG), and physical placement before committing to inventory.',
      'Each saved card automatically receives the next sequential CPX ID and enters the live database across all connected apps.',
    ],
    proTip:
      'In Bulk Grid / Video mode, review and edit any uncertain row inline before clicking Commit All so your catalog stays spotless.',
  },
  {
    id: 'catalog_and_pricing',
    title: 'Catalog Management & Live Market Verification',
    subtitle: 'Search, filter, update placements, refresh TCG market prices, and manage holds.',
    targetView: 'catalog',
    actionLabel: 'Open Catalog',
    roles: ['owner', 'co_owner', 'assistant'],
    steps: [
      'Use search and status filters (In Stock, On Hold, Sold) to locate any card by name, set, number, or CPX ID.',
      'Click any card to inspect full details, edit condition/placement, upload a custom card photo, or place a customer hold.',
      'Run Refresh Prices to pull live market pricing via the verification waterfall; uncertain matches are routed cleanly to Workbench.',
    ],
    proTip:
      'Pin your most-used placement filter during shows so you can verify display-case inventory in seconds.',
  },
  {
    id: 'workbench_audit',
    title: 'Workbench: Fixing Flagged Matches & Set Mappings',
    subtitle: 'Resolve low-confidence price matches or variant ambiguities with one click.',
    targetView: 'workbench',
    actionLabel: 'Open Workbench',
    roles: ['owner', 'co_owner', 'assistant'],
    steps: [
      'Open Workbench whenever the notification bell flags cards needing link or variant confirmation.',
      'Compare the card’s details against the suggested TCG candidates and click Approve Match to lock in the exact edition.',
      'Once approved, the card’s market value and reference link stay locked in across future price checks.',
    ],
    proTip:
      'Clearing Workbench before printing show labels ensures every price sticker reflects the verified edition and finish.',
  },
  {
    id: 'sell_mode_pos',
    title: 'Sell Mode: Counter Checkout & QR Barcode Scanning',
    subtitle: 'Scan a sleeve label QR code or look up cards to close sales and update live stock.',
    targetView: 'sell',
    actionLabel: 'Open Sell Mode',
    roles: ['owner', 'co_owner', 'assistant'],
    steps: [
      'Open Sell Mode and scan a printed CPX QR label with your camera/scanner, or search by card name or ID.',
      'Confirm the final sale price and optional buyer/payment note, then tap Complete Sale.',
      'The card immediately flips to Sold on every connected device so another staff member can never double-sell the same copy.',
    ],
    proTip:
      'Use two devices logged into the same live database at card shows—one running Sell Mode at the table and one scanning new trade-ins.',
  },
  {
    id: 'labels_printers',
    title: 'Custom Label Studio & Direct Printer Exports',
    subtitle: 'Design sleeve/top-loader stickers and print via PDF, ZPL, TSPL, PNG, or CSV.',
    targetView: 'labels',
    actionLabel: 'Open Labels & Printers',
    roles: ['owner', 'co_owner', 'assistant'],
    steps: [
      'Open Labels to see newly added cards and cards whose market price shifted since their last sticker.',
      'Choose a printer preset (Brother QL, DYMO, Zebra, Rollo/Munbyn, Phomemo, or Avery 5-Col sheet) and toggle fields like QR, Grade, or Set.',
      'Export Vector PDF, raw ZPL/TSPL commands, 300 DPI PNG, or send directly over Web Serial / WebUSB / DYMO Connect.',
      'Click Mark Batch Printed so only newly changed cards queue up next time.',
    ],
    proTip:
      'Include the QR code on every sticker so your team can ring up cards in Sell Mode with a single scan.',
  },
  {
    id: 'bulk_boxes',
    title: 'Bulk Boxes & High-Volume Lot Tracking',
    subtitle: 'Track boxed commons, uncommons, and unsorted bulk lots with box labels.',
    targetView: 'bulk',
    actionLabel: 'Open Bulk Boxes',
    roles: ['owner', 'co_owner', 'assistant'],
    steps: [
      'Open Bulk to register numbered storage boxes (BOX-001, BOX-002…) with estimated card counts and contents notes.',
      'Print matching box labels so back-room inventory stays traceable alongside graded slabs and singles.',
    ],
    proTip:
      'Log the set range or era in the description (e.g., "SV Era Holos & Reverses") to make wholesale buyer quotes effortless.',
  },
  {
    id: 'owner_financials_team',
    title: 'Owner Controls: Cost Basis, Profit Reports & Live Team Sync',
    subtitle: 'Protect sensitive margins, analyze ROI, back up JSON, and manage staff sync codes.',
    targetView: 'reports',
    actionLabel: 'Open Reports',
    roles: ['owner', 'co_owner'],
    steps: [
      'Review Inventory Value, Realized Profit, Margin %, and Cost Basis coverage inside the Reports dashboard.',
      'Use Pricing Rules (Settings) to automatically calculate asking prices from live market values.',
      'Keep periodic .json backups via Export in the header—you can roll any .json snapshot back in anytime.',
      'Open Help & Setup → Team Sync to generate or revoke live PAX-XXXX-XXXX invite codes for Assistants and Co-Owners.',
    ],
    proTip:
      'Assign counter helpers the Assistant role: Firestore security rules block Assistant accounts from reading or editing Cost Basis and deleting records.',
  },
];

export const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'faq_two_apps_live',
    category: 'Live Multi-App Sync',
    question: 'How do two apps or devices run the same database simultaneously and update live?',
    answer:
      'There are two ways: (1) Same-Account Multi-Device — sign in with the exact same Google account on both devices (for example, your laptop and show tablet) and both stay live-synced via Firestore in real time. (2) Team Sync Code — the Business Owner generates a PAX-XXXX-XXXX invite code in Help & Setup → Team Sync (or during Onboarding). The second person signs in with their own Google account and enters that code to join the live workspace immediately.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_roll_in_json',
    category: 'Live Multi-App Sync',
    question: 'How do I roll in a previously created database (.json) and share it live?',
    answer:
      'Sign in with Google as the Business Owner, then either use Step 3 of the Onboarding Wizard ("Roll In Existing Database") or click the Import button in the top header and pick your .json backup file. PaxMaster loads your cards, bulk boxes, and sequence counters and automatically pushes the catalog to your live cloud database so every connected app updates within seconds.',
    roles: ['owner', 'co_owner'],
  },
  {
    id: 'faq_owner_vs_assistant',
    category: 'Roles & Access',
    question: 'What is the difference between Business Owner, Co-Owner, and Assistant access?',
    answer:
      'Business Owners have complete control including cost basis, profit reports, pricing rules, database import/export, deletions, and generating/revoking team invite codes. Co-Owners have full operational and financial access to the shared database (except managing invite codes). Assistants can run Catalog, Card Intake, 3×3 Grid/Video Import, Workbench, Sell Mode, Labels, and Bulk Boxes—while Cost Basis, Profit Margins, Financial Reports, Pricing Rules, and record deletions are hidden in the UI and enforced by cloud security rules.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_revoke_staff',
    category: 'Roles & Access',
    question: 'Can I revoke an Assistant’s access or turn off an invite code later?',
    answer:
      'Yes. Open Help & Setup → Team Sync & Setup. You can deactivate any invite code with one click so no new devices can use it, or remove any connected team member immediately. Once removed, their device loses access to the live database.',
    roles: ['owner'],
  },
  {
    id: 'faq_switch_back_own_db',
    category: 'Live Multi-App Sync',
    question: 'I joined a shared shop database—how do I switch back to my own personal database?',
    answer:
      'Open your Cloud Account menu in the top-right header (or Help & Setup → Team Sync & Setup) and click "Leave Shared Database". Your app immediately reconnects to your own private workspace without affecting the shop’s catalog.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_offline_local',
    category: 'Getting Started',
    question: 'Do I have to sign in with Google to start using PaxMaster?',
    answer:
      'No. You can build and test your catalog locally in your browser right away. When you are ready for cloud backup or multi-device live sync, sign in with Google and your existing local inventory automatically migrates into your cloud workspace.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_first_database_order',
    category: 'Getting Started',
    question: 'What is the best workflow when building my very first database from scratch?',
    answer:
      '1) Complete Onboarding and sign in with Google so everything backs up automatically. 2) Set up your Pricing Rules (Owners). 3) Intake your highest-value showcase cards first using Single Scan or 3×3 Grid Import. 4) Clear any flagged items in Workbench. 5) Print QR labels in Label Studio and sleeve them. 6) Use Sell Mode at the counter or shows to keep counts accurate.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_grid_video_import',
    category: 'Scanning & Bulk Import',
    question: 'How do 3×3 Grid Photo and Video Bulk Import work?',
    answer:
      'Inside Intake, switch to Bulk Grid / Video Import. Upload a clear top-down photo of up to 9 cards arranged in a 3×3 grid (such as a binder page) OR a short steady video panning across cards. PaxMaster detects each card, extracts name/set/number/variant, and presents an editable review queue so you can verify everything before committing to inventory.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_workbench_why',
    category: 'Pricing & Sell Mode',
    question: 'Why did a card get sent to Workbench instead of updating automatically?',
    answer:
      'PaxMaster protects your pricing accuracy by flagging cards when a market lookup has multiple close variants (such as Reverse Holo vs. Master Ball or Alternate Art) or a sudden outlier price swing. Approving the exact edition once in Workbench locks the link so future daily checks run smoothly.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_sell_mode_double_sell',
    category: 'Pricing & Sell Mode',
    question: 'What happens if two people look at the same card on two devices during a show?',
    answer:
      'Because both devices subscribe live to the same Firestore workspace, the moment one person completes the sale (or places a customer Hold) in Sell Mode, the card flips to Sold/On Hold on the second device within a second—preventing accidental double-sales.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_label_printers',
    category: 'Labels & Printers',
    question: 'Which label printers and label formats are supported?',
    answer:
      'Label Studio includes built-in templates for Brother QL (DK-1201, DK-1209, DK-2205), DYMO LabelWriter (30334, 30252, 30336), Zebra (ZPL II 2×1, 2.25×1.25), Rollo / Munbyn (TSPL2), Phomemo, and Avery 5-column sleeve sheets. You can export Vector PDFs, raw ZPL/TSPL printer files, 300 DPI PNGs, Mail-Merge CSVs, or print directly over USB/Serial/DYMO Connect.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_reprint_queue',
    category: 'Labels & Printers',
    question: 'How does the automatic price-change label reprint queue work?',
    answer:
      'Whenever a card’s market or asking price changes meaningfully after you already printed its sticker, PaxMaster flags it in Labels & Printers (and notifies you in the bell menu) so you only reprint the stickers whose prices actually went stale.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_cost_basis_privacy',
    category: 'Roles & Access',
    question: 'Can an Assistant inspect or edit what I paid for a card (Cost Basis)?',
    answer:
      'No. In Assistant mode, Cost Basis, Profit Margins, Basis Notes, and Financial Reports are hidden across the interface, and our Firestore security rules reject any write from an Assistant account that tries to set or alter cost_basis or delete cards.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
  {
    id: 'faq_rerun_onboarding',
    category: 'Getting Started',
    question: 'Can I re-open the Onboarding Wizard later to train a new staff member?',
    answer:
      'Yes! Click the Help (?) icon in the top header anytime, switch to the Team Sync & Setup tab, and click "Launch Onboarding Wizard". You can step through either the Business Owner or Assistant training track as many times as you like.',
    roles: ['owner', 'co_owner', 'assistant'],
  },
];
