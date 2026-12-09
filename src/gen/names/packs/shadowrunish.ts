import type { FlavorPack } from '../names'
import { generic } from './generic'

export const shadowrunish: FlavorPack = {
  ...generic,
  id: 'shadowrunish',
  label: 'Sprawl (Shadowrun-ish)',
  tables: {
    ...generic.tables,
    adj: ['Redmond', 'Puyallup', 'Downtown', 'Tacoma', 'Everett', 'Auburn', 'Lower', 'Old', 'North', 'South'],
    corpA: ['Shirasagi', 'Tanaka-Doyle', 'Federated Kord', 'Zeta-Prime', 'Aztek', 'Renraki', 'Evo-Dyne', 'Wuxing-Pac', 'Saeder', 'Mitsuhama-West'],
    riverName: ['Puyallup', 'Duwamish', 'Snoqualmie', 'Cedar', 'Green', 'Nisqually', 'Skykomish', 'Stillaguamish', 'Sammamish', 'Samish', 'Issaquah', 'Tolt', 'Raging', 'Cowlitz', 'Chehalis', 'Skagit', 'Nooksack', 'Dungeness', 'Elwha', 'Hoh', 'Quinault', 'Wynoochee', 'Satsop', 'Deschutes', 'Carbon', 'White', 'Clear', 'Boise', 'Taylor', 'Newaukum', 'Duckabush', 'Tahuya', 'Dosewallips', 'Skokomish'],
    lakeName: ['Washington', 'Union', 'Sammamish', 'Chelan', 'Tapps', 'Steilacoom', 'Kapowsin', 'Meridian', 'Desire', 'Haller', 'Pipe', 'Angle', 'Fenwick', 'Bitter', 'Wilderness', 'Langlois', 'Cavanaugh', 'Shadow', 'Echo', 'Ketchum', 'Pratt', 'Rattlesnake', 'Tradition', 'Cottage', 'Beaver', 'Killarney', 'Spanaway', 'Clear', 'Lawrence', 'Alder', 'Lilliwaup', 'Nahwatzel', 'Sylvia'],
    bayName: ['Elliott', 'Commencement', 'Quartermaster', 'Colvos', 'Carr', 'Budd', 'Case', 'Henderson', 'Totten', 'Hammersley', 'Eld', 'Dyes', 'Sinclair', 'Liberty', 'Rich', 'Port', 'Madison', 'Dabob', 'Hood', 'Possession', 'Penn', 'Everett', 'Padilla', 'Samish', 'Birch', 'Bellingham', 'Discovery', 'Chuckanut', 'Fidalgo', 'Burrows', 'Holmes', 'Agate', 'Oyster'],
    venue: ['The Daze', 'Matchsticks', 'Banshee', 'The Big Rhino', 'Underworld', 'Penumbra', 'Dante\'s', 'The Skeleton'],
  },
  arcologyPatterns: ['{corpA} Arcology Complex', '{corpA} Corporate Court', '{corpA} Spire', 'The {corpA} Tower'],
  arcologyPatternsByDesign: {
    ziggurat: ['The {corpA} Ziggurat', '{corpA} Pyramid', '{corpA} Step Pyramid'],
    cluster: ['{corpA} Towers', '{corpA} Corporate Complex', 'The {corpA} Complex'],
    satellites: ['{corpA} Campus', '{corpA} Spire Campus', 'The {corpA} Spire Annex'],
    twins: ['{corpA} Twin Towers', 'The {corpA} Gemini Towers', 'Gemini {corpA} Complex'],
    crescent: ['{corpA} Crescent', 'The {corpA} Arc', '{corpA} Crescent Complex'],
    stack: ['{corpA} Stack', 'The {corpA} Terraces', '{corpA} Terrace Complex'],
  },
  megablockPatterns: ['{adj} Sprawl Block', 'The {adj} Warrens', '{adj} Housing Stack', '{adj} Barrens Tower'],
  compoundPatterns: ['{corpA} Campus', '{corpA} Research Park', '{corpA} Corporate Compound', 'The {corpA} Enclave'],
  landmarkPatterns: {
    ...generic.landmarkPatterns,
    powerplant: ['{corpA} Power Station', 'Renraki-{adj} Reactor'],
    datafort: ['{corpA} Data Fort', '{corpA} Datahaven'],
    droneport: ['{corpA} Droneport', 'Aztek Drone Hub {adj}'],
    supermarket: ['Stuffer Shack', 'Stuffer Shack {adj}'],
    discounter: ['Q-Mart', 'Cut-Rate {adj}'],
    clinic: ['DocWagon Clinic {place}', '{corpA} Trauma Center'],
    park: ['{place} Green', '{adj} Commons'],
  },
  poiTypes: [
    ...generic.poiTypes.filter((p) => p.type !== 'arcology' && p.type !== 'megablock' && p.type !== 'corp_campus'),
    { type: 'talismonger', label: 'Talismonger', zones: ['slum', 'residential', 'entertainment'], namePatterns: ['{adj} Talismans', '{street} Charms'] },
    { type: 'matrix_hub', label: 'Matrix hub', zones: ['corp', 'entertainment', 'residential'], namePatterns: ['{corpA} Grid Node', '{street} Hub'] },
    { type: 'arcology', label: 'Arcology', zones: ['corp'], namePatterns: ['{corpA} Arcology Complex', '{corpA} Corporate Court', '{corpA} Spire', 'The {corpA} Tower'] },
    { type: 'megablock', label: 'Megablock', zones: ['slum'], namePatterns: ['{adj} Sprawl Block', 'The {adj} Warrens', '{adj} Housing Stack', '{adj} Barrens Tower'] },
    { type: 'corp_campus', label: 'Corporate campus', zones: ['corp'], namePatterns: ['{corpA} Campus', '{corpA} Research Park', '{corpA} Corporate Compound', 'The {corpA} Enclave'] },
  ],
}
