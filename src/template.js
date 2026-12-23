// Smallest useful place: a baseplate and a spawn. Studio fills in every other service and property.
// Lighting is explicit (Realistic style, Unified technology): without it Studio takes the file for an old one,
// changes its look and opens a "Lighting Technology Migration" dialog that blocks close_place.
const cframe = (y) =>
  `<CoordinateFrame name="CFrame"><X>0</X><Y>${y}</Y><Z>0</Z><R00>1</R00><R01>0</R01><R02>0</R02><R10>0</R10><R11>1</R11><R12>0</R12><R20>0</R20><R21>0</R21><R22>1</R22></CoordinateFrame>`;

const part = (cls, referent, name, y, [sx, sy, sz], color) => `
    <Item class="${cls}" referent="${referent}">
      <Properties>
        <string name="Name">${name}</string>
        <bool name="Anchored">true</bool>
        ${cframe(y)}
        <Vector3 name="size"><X>${sx}</X><Y>${sy}</Y><Z>${sz}</Z></Vector3>
        <Color3uint8 name="Color3uint8">${color}</Color3uint8>
        <token name="TopSurface">0</token>
        <token name="BottomSurface">0</token>
      </Properties>
    </Item>`;

export const BASEPLATE_RBXLX = `<roblox version="4">
  <Item class="Workspace" referent="RBX0">
    <Properties><string name="Name">Workspace</string></Properties>${part("Part", "RBX1", "Baseplate", -8, [512, 16, 512], 0xff5b9a4c)}${part("SpawnLocation", "RBX2", "SpawnLocation", 0.5, [12, 1, 12], 0xffa3a2a5)}
  </Item>
  <Item class="Lighting" referent="RBX3">
    <Properties>
      <string name="Name">Lighting</string>
      <bool name="GlobalShadows">true</bool>
      <token name="LightingStyle">0</token>
      <bool name="PrioritizeLightingQuality">true</bool>
      <token name="Technology">5</token>
    </Properties>
  </Item>
</roblox>
`;
