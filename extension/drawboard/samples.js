/** The pictures 3D can be tried with (D622), each with its five maps beside it, made with Nano Banana 3. `names`: what each colour of its Segments is. */
export const SAMPLES = [
  {
    key: 'street',
    name: 'Street',
    names: [
      { name: 'Bicycle', color: [255, 0, 0] }, { name: 'Lantern', color: [0, 255, 0] }, { name: 'Bench', color: [0, 0, 255] },
      { name: 'Cat', color: [255, 255, 0] }, { name: 'Plant', color: [255, 0, 255] }, { name: 'Pot', color: [0, 255, 255] },
    ],
  },
  {
    key: 'library',
    name: 'Library',
    names: [
      { name: 'Globe', color: [255, 0, 0] }, { name: 'Armchair', color: [0, 255, 0] }, { name: 'Round table', color: [0, 0, 255] },
      { name: 'Brass lamp', color: [255, 255, 0] }, { name: 'Stack of books', color: [255, 0, 255] },
    ],
  },
  {
    key: 'greenhouse',
    name: 'Greenhouse',
    names: [
      { name: 'Wheelbarrow', color: [255, 0, 0] }, { name: 'Lemon tree', color: [0, 255, 0] }, { name: 'Blue pot', color: [0, 0, 255] },
      { name: 'Watering can', color: [255, 255, 0] }, { name: 'Crate of pumpkins', color: [255, 0, 255] },
    ],
  },
  {
    key: 'spaceship',
    name: 'Spaceship',
    names: [
      { name: 'Cargo crate', color: [255, 0, 0] }, { name: 'Robot', color: [0, 255, 0] }, { name: 'Swivel chair', color: [0, 0, 255] },
      { name: 'Space helmet', color: [255, 255, 0] },
    ],
  },
  {
    key: 'market',
    name: 'Market',
    names: [
      { name: 'Cart of oranges', color: [255, 0, 0] }, { name: 'Clay jar', color: [0, 255, 0] }, { name: 'Basket of bread', color: [0, 0, 255] },
      { name: 'Barrel', color: [255, 255, 0] }, { name: 'Watermelon', color: [255, 0, 255] }, { name: 'Red lantern', color: [0, 255, 255] },
    ],
  },
  {
    key: 'workshop',
    name: 'Workshop',
    names: [
      { name: 'Rocking horse', color: [255, 0, 0] }, { name: 'Stool', color: [0, 255, 0] }, { name: 'Teddy bear', color: [0, 0, 255] },
      { name: 'Toolbox', color: [255, 255, 0] }, { name: 'Workbench', color: [255, 0, 255] }, { name: 'Toy train', color: [0, 255, 255] },
    ],
  },
];
/** Where one of a sample's pictures is. */
export const sampleUrl = (key, picture) => new URL(`./samples/${key}/${picture}.webp`, import.meta.url).href;
