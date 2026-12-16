export interface SeedStopDef {
  sequenceOrder: number;
  name: string;
  latitude: number;
  longitude: number;
}

export interface SeedRouteDef {
  code: string;
  name: string;
  colorHex: string;
  maxSpeedKmh: number;
  deviationThresholdMeters: number;
  /** Polyline coordinates as [latitude, longitude] pairs */
  waypoints: [number, number][];
  stops: SeedStopDef[];
}

/**
 * 100% synthetic demonstration routes across Ahmedabad corridors.
 * Not affiliated with any real transport authority.
 */
export const AHMEDABAD_SYNTHETIC_ROUTES: SeedRouteDef[] = [
  {
    code: 'TP-101',
    name: 'SG Highway Express (Sarkhej - Vaishnodevi)',
    colorHex: '#0EA5E9',
    maxSpeedKmh: 65,
    deviationThresholdMeters: 150,
    waypoints: [
      [22.9896, 72.4992],
      [23.0032, 72.5015],
      [23.0145, 72.5042],
      [23.0278, 72.5068],
      [23.0385, 72.5105],
      [23.0528, 72.5162],
      [23.0684, 72.5234],
      [23.0842, 72.5315],
      [23.1024, 72.5398],
      [23.1188, 72.5468],
    ],
    stops: [
      { sequenceOrder: 1, name: 'Sarkhej Circle (Sim)', latitude: 22.9896, longitude: 72.4992 },
      { sequenceOrder: 2, name: 'Prahlad Nagar (Sim)', latitude: 23.0145, longitude: 72.5042 },
      { sequenceOrder: 3, name: 'Iskcon Crossroad (Sim)', latitude: 23.0278, longitude: 72.5068 },
      { sequenceOrder: 4, name: 'Pakwan Junction (Sim)', latitude: 23.0385, longitude: 72.5105 },
      { sequenceOrder: 5, name: 'Thaltej Crossroad (Sim)', latitude: 23.0528, longitude: 72.5162 },
      { sequenceOrder: 6, name: 'Sola Bridge (Sim)', latitude: 23.0684, longitude: 72.5234 },
      { sequenceOrder: 7, name: 'Gota Crossroad (Sim)', latitude: 23.1024, longitude: 72.5398 },
      { sequenceOrder: 8, name: 'Vaishnodevi Circle (Sim)', latitude: 23.1188, longitude: 72.5468 },
    ],
  },
  {
    code: 'TP-102',
    name: 'Ashram Heritage Corridor (Vasna - Chandkheda)',
    colorHex: '#10B981',
    maxSpeedKmh: 55,
    deviationThresholdMeters: 150,
    waypoints: [
      [23.0018, 72.5514],
      [23.0112, 72.5632],
      [23.0218, 72.5698],
      [23.0342, 72.5706],
      [23.0472, 72.5724],
      [23.0604, 72.5802],
      [23.0762, 72.5868],
      [23.0928, 72.5914],
      [23.1086, 72.5948],
    ],
    stops: [
      { sequenceOrder: 1, name: 'Vasna Terminal (Sim)', latitude: 23.0018, longitude: 72.5514 },
      { sequenceOrder: 2, name: 'Paldi Plaza (Sim)', latitude: 23.0112, longitude: 72.5632 },
      { sequenceOrder: 3, name: 'Ellisbridge West (Sim)', latitude: 23.0218, longitude: 72.5698 },
      { sequenceOrder: 4, name: 'Income Tax Circle (Sim)', latitude: 23.0342, longitude: 72.5706 },
      { sequenceOrder: 5, name: 'Usmanpura (Sim)', latitude: 23.0472, longitude: 72.5724 },
      {
        sequenceOrder: 6,
        name: 'Sabarmati Ashram Gate (Sim)',
        latitude: 23.0604,
        longitude: 72.5802,
      },
      { sequenceOrder: 7, name: 'Motera Cross (Sim)', latitude: 23.0928, longitude: 72.5914 },
      { sequenceOrder: 8, name: 'Chandkheda North (Sim)', latitude: 23.1086, longitude: 72.5948 },
    ],
  },
  {
    code: 'TP-103',
    name: 'Central Loop (Kalupur - CG Road - Paldi)',
    colorHex: '#F59E0B',
    maxSpeedKmh: 50,
    deviationThresholdMeters: 150,
    waypoints: [
      [23.0268, 72.6004],
      [23.0252, 72.5882],
      [23.0246, 72.5794],
      [23.0285, 72.5632],
      [23.0318, 72.5568],
      [23.0225, 72.5542],
      [23.0124, 72.5618],
      [23.0185, 72.5762],
      [23.0268, 72.6004],
    ],
    stops: [
      {
        sequenceOrder: 1,
        name: 'Kalupur Station Hub (Sim)',
        latitude: 23.0268,
        longitude: 72.6004,
      },
      { sequenceOrder: 2, name: 'Relief Road East (Sim)', latitude: 23.0252, longitude: 72.5882 },
      {
        sequenceOrder: 3,
        name: 'Lal Darwaza Central (Sim)',
        latitude: 23.0246,
        longitude: 72.5794,
      },
      {
        sequenceOrder: 4,
        name: 'Navrangpura Stadium (Sim)',
        latitude: 23.0318,
        longitude: 72.5568,
      },
      { sequenceOrder: 5, name: 'CG Road Municipal (Sim)', latitude: 23.0225, longitude: 72.5542 },
      { sequenceOrder: 6, name: 'Paldi Bridge (Sim)', latitude: 23.0124, longitude: 72.5618 },
    ],
  },
  {
    code: 'TP-104',
    name: 'East-West Connector (Naroda - Vastrapur - Bopal)',
    colorHex: '#A855F7',
    maxSpeedKmh: 60,
    deviationThresholdMeters: 150,
    waypoints: [
      [23.0688, 72.6524],
      [23.0496, 72.6348],
      [23.0365, 72.6184],
      [23.0272, 72.6002],
      [23.0312, 72.5768],
      [23.0345, 72.5488],
      [23.0358, 72.5296],
      [23.0318, 72.4954],
      [23.0332, 72.4678],
    ],
    stops: [
      { sequenceOrder: 1, name: 'Naroda Industrial (Sim)', latitude: 23.0688, longitude: 72.6524 },
      { sequenceOrder: 2, name: 'Bapunagar Cross (Sim)', latitude: 23.0496, longitude: 72.6348 },
      { sequenceOrder: 3, name: 'Kalupur West (Sim)', latitude: 23.0272, longitude: 72.6002 },
      { sequenceOrder: 4, name: 'University Plaza (Sim)', latitude: 23.0345, longitude: 72.5488 },
      { sequenceOrder: 5, name: 'Vastrapur Lake (Sim)', latitude: 23.0358, longitude: 72.5296 },
      { sequenceOrder: 6, name: 'Ambli Cross (Sim)', latitude: 23.0318, longitude: 72.4954 },
      {
        sequenceOrder: 7,
        name: 'South Bopal Terminal (Sim)',
        latitude: 23.0332,
        longitude: 72.4678,
      },
    ],
  },
  {
    code: 'TP-105',
    name: 'Riverfront South Line (Maninagar - Kankaria - Satellite)',
    colorHex: '#EC4899',
    maxSpeedKmh: 55,
    deviationThresholdMeters: 150,
    waypoints: [
      [22.9964, 72.6118],
      [23.0056, 72.6012],
      [23.0094, 72.5865],
      [23.0118, 72.5682],
      [23.0148, 72.5462],
      [23.0212, 72.5284],
      [23.0274, 72.5122],
    ],
    stops: [
      { sequenceOrder: 1, name: 'Maninagar Station (Sim)', latitude: 22.9964, longitude: 72.6118 },
      { sequenceOrder: 2, name: 'Kankaria Lakefront (Sim)', latitude: 23.0056, longitude: 72.6012 },
      { sequenceOrder: 3, name: 'Jamalpur South (Sim)', latitude: 23.0094, longitude: 72.5865 },
      {
        sequenceOrder: 4,
        name: 'Riverfront Promenade (Sim)',
        latitude: 23.0118,
        longitude: 72.5682,
      },
      { sequenceOrder: 5, name: 'Nehrunagar Circle (Sim)', latitude: 23.0148, longitude: 72.5462 },
      { sequenceOrder: 6, name: 'Shivranjani Cross (Sim)', latitude: 23.0212, longitude: 72.5284 },
      { sequenceOrder: 7, name: 'Satellite West (Sim)', latitude: 23.0274, longitude: 72.5122 },
    ],
  },
];
