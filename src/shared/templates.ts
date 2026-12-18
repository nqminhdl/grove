import {
  APP_SCHEMA_VERSION,
  ORGANIC_BRANCH_PALETTE,
  type MindmapTemplateId,
} from './limits.ts';
import type {
  BoardDocument,
  BoardDocumentV1,
  BoardDocumentV2,
  MindElement,
} from './schema.ts';

export interface MindmapTemplateDefinition {
  id: MindmapTemplateId;
  name: string;
  badge: string;
  description: string;
}

export const MINDMAP_TEMPLATES: readonly MindmapTemplateDefinition[] = [
  {
    id: 'classic',
    name: 'Classic Mindmap',
    badge: 'Default',
    description: 'Balanced radial map with rounded topic cards and curved connectors.',
  },
  {
    id: 'organic',
    name: 'Organic Flow',
    badge: 'Underline',
    description: 'Box-free underline branches with smooth multi-color curved paths on both sides.',
  },
  {
    id: 'capsule-mind',
    name: 'Vivid Capsule',
    badge: 'Pills',
    description: 'Solid colorful capsule pills per branch matching a bold dark center hub.',
  },
  {
    id: 'vivid-grid',
    name: 'Navy Hub & Cards',
    badge: 'Slate Lines',
    description: 'Deep navy hub linked by crisp neutral curves to vivid color-coded cards.',
  },
  {
    id: 'concept-pastel',
    name: 'Concept Pastel',
    badge: 'Pastel',
    description: 'Mixed soft pastel concept cards connected with dark ink curved branches.',
  },
  {
    id: 'business-hybrid',
    name: 'Business Hybrid',
    badge: 'Mixed',
    description: 'Colorful level-1 pills branching out into crisp color-matched underline leaves.',
  },
  {
    id: 'logic-right',
    name: 'Logic Outline',
    badge: 'Right',
    description: 'Left-to-right underline breakdown suited for technical specs and roadmaps.',
  },
  {
    id: 'hierarchy-down',
    name: 'Hierarchy Chart',
    badge: 'Top-Down',
    description: 'Vertical bracket structure with boxed nodes and clean step connectors.',
  },
] as const;

function makeTopic(text: string): MindElement['data']['topic'] {
  return {
    type: 'paragraph',
    children: [{ text }],
  };
}

interface BranchSpec {
  title: string;
  fill?: string;
  strokeColor?: string;
  branchColor?: string;
  children?: Array<string | BranchSpec>;
}

function makeBranchNode(
  id: string,
  text: string,
  options: {
    shape?: 'round-rectangle' | 'underline';
    branchShape?: 'bight' | 'polyline';
    branchColor?: string;
    branchWidth?: number;
    strokeColor?: string;
    strokeWidth?: number;
    fill?: string;
    children?: MindElement[];
  } = {},
): MindElement {
  return {
    id,
    type: 'mind_child',
    ...(options.shape !== undefined ? { shape: options.shape } : {}),
    ...(options.branchShape !== undefined ? { branchShape: options.branchShape } : {}),
    ...(options.branchColor !== undefined ? { branchColor: options.branchColor } : {}),
    ...(options.branchWidth !== undefined ? { branchWidth: options.branchWidth } : {}),
    ...(options.strokeColor !== undefined ? { strokeColor: options.strokeColor } : {}),
    ...(options.strokeWidth !== undefined ? { strokeWidth: options.strokeWidth } : {}),
    ...(options.fill !== undefined ? { fill: options.fill } : {}),
    data: {
      topic: makeTopic(text),
    },
    children: options.children ?? [],
  };
}

function buildSpecTree(
  prefix: string,
  specs: readonly BranchSpec[],
  defaults: {
    shape?: 'round-rectangle' | 'underline';
    branchShape?: 'bight' | 'polyline';
    branchWidth?: number;
    leafShape?: 'round-rectangle' | 'underline';
    leafBranchWidth?: number;
  },
  depth = 1,
): MindElement[] {
  return specs.map((spec, idx) => {
    const id = `${prefix}-${depth}-${idx + 1}`;
    const childSpecs: BranchSpec[] = (spec.children ?? []).map((c) =>
      typeof c === 'string'
        ? {
            title: c,
            fill: spec.fill,
            strokeColor: spec.strokeColor ?? spec.fill,
            branchColor: spec.branchColor ?? spec.fill,
          }
        : {
            ...c,
            fill: c.fill ?? spec.fill,
            strokeColor: c.strokeColor ?? c.fill ?? spec.strokeColor,
            branchColor: c.branchColor ?? spec.branchColor ?? spec.fill,
          },
    );
    const useLeafShape = depth >= 2 && defaults.leafShape !== undefined ? defaults.leafShape : defaults.shape;
    const isUnderline = useLeafShape === 'underline';
    const branchColor = spec.branchColor ?? spec.fill;

    return makeBranchNode(id, spec.title, {
      shape: useLeafShape,
      branchShape: defaults.branchShape,
      branchColor,
      branchWidth:
        depth >= 2 && defaults.leafBranchWidth !== undefined
          ? defaults.leafBranchWidth
          : defaults.branchWidth,
      ...(isUnderline
        ? {}
        : {
            ...(spec.fill !== undefined ? { fill: spec.fill } : {}),
            ...(spec.strokeColor !== undefined
              ? { strokeColor: spec.strokeColor }
              : spec.fill !== undefined
                ? { strokeColor: spec.fill }
                : {}),
          }),
      children: buildSpecTree(`${prefix}-${idx + 1}`, childSpecs, defaults, depth + 1),
    });
  });
}

function buildOrganicTemplateRoot(safeTitle: string): MindElement {
  const specs: Array<{ title: string; leaves: string[] }> = [
    { title: 'Goals & Scope', leaves: ['Core Objective', 'Key Outcomes'] },
    { title: 'Architecture', leaves: ['Components', 'Data Flow'] },
    { title: 'Operations', leaves: ['Monitoring', 'Runbooks'] },
    { title: 'Prerequisites', leaves: ['Onboarding', 'Documentation'] },
    { title: 'Workflow', leaves: ['Review Process', 'Launch Checklist'] },
    { title: 'Metrics & KPIs', leaves: ['Reliability', 'Response Time'] },
  ];

  const children = buildSpecTree(
    'org',
    specs.map((spec, idx) => ({
      title: spec.title,
      branchColor: ORGANIC_BRANCH_PALETTE[idx % ORGANIC_BRANCH_PALETTE.length]!,
      children: spec.leaves,
    })),
    { shape: 'underline', branchShape: 'bight' },
  );

  return {
    id: 'root-node-1',
    type: 'mindmap',
    isRoot: true,
    layout: 'standard',
    rightNodeCount: 3,
    shape: 'round-rectangle',
    branchShape: 'bight',
    branchWidth: 2,
    strokeColor: '#94a3b8',
    strokeWidth: 1.5,
    points: [[0, 0]],
    data: { topic: makeTopic(safeTitle) },
    children,
  };
}

function buildCapsuleMindTemplateRoot(safeTitle: string): MindElement {
  const branchSpecs: BranchSpec[] = [
    {
      title: 'Subtopic',
      fill: '#4fd1c5',
      children: [
        { title: 'Topic A', children: ['Detail 1', 'Detail 2'] },
        { title: 'Topic B', children: ['Detail 3'] },
      ],
    },
    {
      title: 'Subtopic',
      fill: '#7c5dfa',
      children: [
        { title: 'Topic C', children: [] },
        { title: 'Topic D', children: ['Item 1', 'Item 2', 'Item 3'] },
      ],
    },
    {
      title: 'Subtopic',
      fill: '#facc15',
      children: [
        { title: 'Topic E', children: ['Point 1', 'Point 2'] },
        { title: 'Topic F', children: [] },
      ],
    },
    {
      title: 'Subtopic',
      fill: '#f97316',
      children: [
        { title: 'Topic G', children: ['Note 1'] },
        { title: 'Topic H', children: [] },
        { title: 'Topic I', children: ['Note 2'] },
      ],
    },
  ];

  return {
    id: 'root-node-1',
    type: 'mindmap',
    isRoot: true,
    layout: 'standard',
    rightNodeCount: 2,
    shape: 'round-rectangle',
    branchShape: 'bight',
    branchWidth: 2.5,
    fill: '#1e293b',
    strokeColor: '#1e293b',
    points: [[0, 0]],
    data: { topic: makeTopic(safeTitle) },
    children: buildSpecTree('cap', branchSpecs, {
      shape: 'round-rectangle',
      branchShape: 'bight',
      branchWidth: 2.5,
    }),
  };
}

function buildVividGridTemplateRoot(safeTitle: string): MindElement {
  const branchSpecs: BranchSpec[] = [
    {
      title: 'Discovery',
      fill: '#d9c148',
      branchColor: '#94a3b8',
      children: ['Requirements', 'Constraints', 'Timeline'],
    },
    {
      title: 'Execution',
      fill: '#0fb981',
      branchColor: '#94a3b8',
      children: [
        { title: 'Frontend', branchColor: '#94a3b8', children: ['Canvas', 'Export'] },
        { title: 'Backend', branchColor: '#94a3b8', children: ['SQLite', 'Security'] },
      ],
    },
    {
      title: 'Strategy',
      fill: '#e15b64',
      branchColor: '#94a3b8',
      children: [
        { title: 'Scope', branchColor: '#94a3b8', children: ['Core Goals', 'Non-Goals'] },
        { title: 'Milestones', branchColor: '#94a3b8', children: [] },
      ],
    },
    {
      title: 'Operations',
      fill: '#4b6ea8',
      branchColor: '#94a3b8',
      children: ['Monitoring', 'Backups', 'Support'],
    },
  ];

  return {
    id: 'root-node-1',
    type: 'mindmap',
    isRoot: true,
    layout: 'standard',
    rightNodeCount: 2,
    shape: 'round-rectangle',
    branchShape: 'bight',
    branchColor: '#94a3b8',
    branchWidth: 1.5,
    fill: '#0f172a',
    strokeColor: '#0f172a',
    points: [[0, 0]],
    data: { topic: makeTopic(safeTitle) },
    children: buildSpecTree('vgrid', branchSpecs, {
      shape: 'round-rectangle',
      branchShape: 'bight',
      branchWidth: 1.5,
    }),
  };
}

function buildConceptPastelTemplateRoot(safeTitle: string): MindElement {
  const branchSpecs: BranchSpec[] = [
    {
      title: 'Research',
      fill: '#a7f3d0',
      strokeColor: '#6ee7b7',
      branchColor: '#1e293b',
      children: [
        { title: 'Interviews', fill: '#fbcfe8', strokeColor: '#f9a8d4', branchColor: '#1e293b' },
        { title: 'Insights', fill: '#fed7aa', strokeColor: '#fdba74', branchColor: '#1e293b' },
      ],
    },
    {
      title: 'Design',
      fill: '#fde68a',
      strokeColor: '#fcd34d',
      branchColor: '#1e293b',
      children: [
        { title: 'Wireframes', fill: '#fbcfe8', strokeColor: '#f9a8d4', branchColor: '#1e293b' },
        { title: 'Flows', fill: '#c7d2fe', strokeColor: '#a5b4fc', branchColor: '#1e293b' },
      ],
    },
    {
      title: 'Concepts',
      fill: '#c7d2fe',
      strokeColor: '#a5b4fc',
      branchColor: '#1e293b',
      children: [
        { title: 'Core Model', fill: '#93c5fd', strokeColor: '#60a5fa', branchColor: '#1e293b' },
        { title: 'Use Cases', fill: '#fbcfe8', strokeColor: '#f9a8d4', branchColor: '#1e293b' },
      ],
    },
    {
      title: 'Launch',
      fill: '#818cf8',
      strokeColor: '#6366f1',
      branchColor: '#1e293b',
      children: [
        { title: 'Checklist', fill: '#fde68a', strokeColor: '#fcd34d', branchColor: '#1e293b' },
        { title: 'Feedback', fill: '#a7f3d0', strokeColor: '#6ee7b7', branchColor: '#1e293b' },
      ],
    },
  ];

  return {
    id: 'root-node-1',
    type: 'mindmap',
    isRoot: true,
    layout: 'standard',
    rightNodeCount: 2,
    shape: 'round-rectangle',
    branchShape: 'bight',
    branchColor: '#1e293b',
    branchWidth: 2,
    fill: '#bae6fd',
    strokeColor: '#7dd3fc',
    points: [[0, 0]],
    data: { topic: makeTopic(safeTitle) },
    children: buildSpecTree('cpt', branchSpecs, {
      shape: 'round-rectangle',
      branchShape: 'bight',
      branchWidth: 2,
    }),
  };
}

function buildBusinessHybridTemplateRoot(safeTitle: string): MindElement {
  const branchSpecs: BranchSpec[] = [
    {
      title: 'Meeting',
      fill: '#e15b64',
      branchColor: '#e15b64',
      children: ['SEO', 'Blog / Website', 'Social Media', 'Press Release'],
    },
    {
      title: 'Sales',
      fill: '#f97316',
      branchColor: '#f97316',
      children: ['Tracking', 'Inventory'],
    },
    {
      title: 'Finance',
      fill: '#eab308',
      branchColor: '#eab308',
      children: ['Development', 'Customer Service'],
    },
    {
      title: 'Administration',
      fill: '#0891b2',
      branchColor: '#0891b2',
      children: ['HR', 'Recruitment', 'Management'],
    },
    {
      title: 'Product',
      fill: '#16a34a',
      branchColor: '#16a34a',
      children: ['Investment', 'Payroll', 'Shares'],
    },
  ];

  return {
    id: 'root-node-1',
    type: 'mindmap',
    isRoot: true,
    layout: 'standard',
    rightNodeCount: 3,
    shape: 'round-rectangle',
    branchShape: 'bight',
    branchWidth: 2,
    fill: '#1f2937',
    strokeColor: '#1f2937',
    points: [[0, 0]],
    data: { topic: makeTopic(safeTitle) },
    children: buildSpecTree('biz', branchSpecs, {
      shape: 'round-rectangle',
      leafShape: 'underline',
      branchShape: 'bight',
      branchWidth: 2,
      leafBranchWidth: 3,
    }),
  };
}

function buildLogicRightTemplateRoot(safeTitle: string): MindElement {
  const specs: BranchSpec[] = [
    { title: 'Problem Context', branchColor: '#3b82f6', children: ['User Pain', 'Constraints'] },
    { title: 'Architecture', branchColor: '#06b6d4', children: ['Modules', 'Storage'] },
    { title: 'Delivery Plan', branchColor: '#10b981', children: ['Milestones', 'Verification'] },
  ];

  return {
    id: 'root-node-1',
    type: 'mindmap',
    isRoot: true,
    layout: 'right',
    shape: 'round-rectangle',
    branchShape: 'bight',
    branchWidth: 2,
    strokeColor: '#3b82f6',
    strokeWidth: 2,
    points: [[0, 0]],
    data: { topic: makeTopic(safeTitle) },
    children: buildSpecTree('logic', specs, {
      shape: 'underline',
      branchShape: 'bight',
    }),
  };
}

function buildHierarchyDownTemplateRoot(safeTitle: string): MindElement {
  const specs: BranchSpec[] = [
    { title: 'Platform', strokeColor: '#3b82f6', branchColor: '#3b82f6', children: ['Core API', 'SQLite Store'] },
    { title: 'Workspace', strokeColor: '#8b5cf6', branchColor: '#8b5cf6', children: ['Canvas', 'Exporter'] },
    { title: 'Quality', strokeColor: '#10b981', branchColor: '#10b981', children: ['Unit Tests', 'E2E Gate'] },
  ];

  return {
    id: 'root-node-1',
    type: 'mindmap',
    isRoot: true,
    layout: 'downward',
    shape: 'round-rectangle',
    branchShape: 'polyline',
    branchWidth: 2,
    strokeColor: '#475569',
    strokeWidth: 2,
    points: [[0, 0]],
    data: { topic: makeTopic(safeTitle) },
    children: buildSpecTree('hier', specs, {
      shape: 'round-rectangle',
      branchShape: 'polyline',
    }),
  };
}

function buildClassicTemplateRoot(safeTitle: string): MindElement {
  return {
    id: 'root-node-1',
    type: 'mindmap',
    isRoot: true,
    layout: 'standard',
    rightNodeCount: 2,
    points: [[0, 0]],
    data: {
      topic: makeTopic(safeTitle),
    },
    children: [
      makeBranchNode('branch-node-1', 'Main Idea 1'),
      makeBranchNode('branch-node-2', 'Main Idea 2'),
    ],
  };
}

/** Builds a schema-valid starter mindmap document from the requested template preset. */
export function buildTemplateBoardDocument(
  templateId: MindmapTemplateId = 'classic',
  rootTitle = 'Central Topic',
  schemaVersion: 1 | 2 = APP_SCHEMA_VERSION,
): BoardDocumentV1 | BoardDocumentV2 {
  const safeTitle = rootTitle.trim() || 'Central Topic';
  let root: MindElement;
  switch (templateId) {
    case 'organic':
      root = buildOrganicTemplateRoot(safeTitle);
      break;
    case 'capsule-mind':
      root = buildCapsuleMindTemplateRoot(safeTitle);
      break;
    case 'vivid-grid':
      root = buildVividGridTemplateRoot(safeTitle);
      break;
    case 'concept-pastel':
      root = buildConceptPastelTemplateRoot(safeTitle);
      break;
    case 'business-hybrid':
      root = buildBusinessHybridTemplateRoot(safeTitle);
      break;
    case 'logic-right':
      root = buildLogicRightTemplateRoot(safeTitle);
      break;
    case 'hierarchy-down':
      root = buildHierarchyDownTemplateRoot(safeTitle);
      break;
    case 'classic':
    default:
      root = buildClassicTemplateRoot(safeTitle);
      break;
  }

  if (schemaVersion === 1) {
    return { schemaVersion: 1, elements: [root] };
  }
  return { schemaVersion: 2, elements: [root] } satisfies BoardDocument;
}
