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
];
/** Where one of a sample's pictures is. */
export const sampleUrl = (key, picture) => new URL(`./samples/${key}/${picture}.webp`, import.meta.url).href;
