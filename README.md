# Cardboarder

Turn 3D models (`.stl` and `.obj`) into cuttable cardboard and sheet-material templates right in the browser.

**Live app:** https://vladnik.github.io/cardboarder/

## Features

- **3D Model Import & Repair**: Load `.stl` and `.obj` files with automatic vertex welding, mesh simplification, and basic mesh repair.
- **Multiple Slicing Styles**:
  - **Stacked Layers**: Slice a model into flat layers with optional alignment dowel holes.
  - **Waffle Structure**: Generate interlocking slotted ribs with configurable spacing, offsets, and notch clearance.
  - **Surface Unfolding**: Unfold meshes and submeshes into papercraft-style flat patterns with glue tabs and mountain/valley fold lines.
- **Interactive 3D Preview**: Rotate, scale, and crop models, and compare real-world dimensions against reference objects (can, mug, A4 sheet, human).
- **Sheet Packing & Export**: Automatically pack parts onto physical sheet sizes and export to **SVG** or **PDF** with cut lines, fold lines, alignment marks, labels, calibration squares, and 3D assembly reference pages.
- **Project Save & Load**: Save your workspace and settings to a project file and reload it later.

## Getting Started

### Prerequisites

- Node.js 20+ and npm

### Installation

```bash
npm install
```

### Development

```bash
npm run dev
```

### Build & Preview

```bash
npm run build
npm run preview
```

### Testing & Typechecking

```bash
npm test
npm run typecheck
```

## License

Cardboarder is available under a dual license:

- **Free for Personal & Noncommercial Use**: Licensed under the [PolyForm Noncommercial License 1.0.0](./LICENSE). You may use, modify, and share it freely for personal, hobby, educational, or other noncommercial purposes.
- **Commercial Use**: If you intend to use Cardboarder for commercial purposes or to make money from it, you must purchase a commercial license. Contact Volodymyr Ladnik at Volodymyr.UA@gmail.com for licensing inquiries.
