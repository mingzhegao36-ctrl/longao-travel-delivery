export interface Coordinates {
  latitude: number;
  longitude: number;
}
interface Place {
  latitude?: number;
  longitude?: number;
  name: string;
  address?: string;
  id: string;
}
export function hasCoordinates<T extends {
  latitude?: number;
  longitude?: number;
}>(value: T): value is T & Coordinates {
  return typeof value.latitude === 'number' && Number.isFinite(value.latitude) && Math.abs(value.latitude) <= 90
    && typeof value.longitude === 'number' && Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180;
}
export function distanceKm(from: Coordinates, to: Coordinates) {
  const rad = (value: number) => value * Math.PI / 180;
  const a = Math.sin(rad(to.latitude - from.latitude) / 2) ** 2
    + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(rad(to.longitude - from.longitude) / 2) ** 2;
  return 6371.0088 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, a))));
}
export function stationDistances(stations: Place[], point: Coordinates | null) {
  const result: Record<string, {
    text: string;
    nearest: boolean;
  }> = {};
  if (!point || !hasCoordinates(point))
    return result;
  const rows = stations.filter(hasCoordinates).map(station => ({ id: station.id, distance: distanceKm(point, station) }));
  const nearest = [...rows].sort((a, b) => a.distance - b.distance)[0]?.id;
  for (const row of rows)
    result[row.id] = { text: `距您 ${row.distance.toFixed(1)} km`, nearest: row.id === nearest };
  return result;
}
export function currentLocation(automatic = false): Promise<Coordinates | null> {
  return new Promise(resolve => {
    const locate = () => {
      if (typeof wx.getLocation !== 'function') {
        resolve(null);
        return;
      }
      try {
        wx.getLocation({ type: 'gcj02', isHighAccuracy: false,
          success: value => resolve(hasCoordinates(value) ? { latitude: value.latitude, longitude: value.longitude } : null),
          fail: () => resolve(null) });
      }
      catch {
        resolve(null);
      }
    };
    if (!automatic) {
      locate();
      return;
    }
    // On entry, only use existing permission. First-time consent requires a tap.
    if (typeof wx.getSetting !== 'function') {
      resolve(null);
      return;
    }
    try {
      wx.getSetting({ success: value => value.authSetting['scope.userLocation'] === true ? locate() : resolve(null),
        fail: () => resolve(null) });
    }
    catch {
      resolve(null);
    }
  });
}
export function navigateStation(station: Place): Promise<boolean> {
  return new Promise(resolve => {
    if (!hasCoordinates(station) || typeof wx.openLocation !== 'function') {
      resolve(false);
      return;
    }
    try {
      wx.openLocation({ latitude: station.latitude, longitude: station.longitude, name: station.name,
        address: station.address || '', scale: 16, success: () => resolve(true), fail: () => resolve(false) });
    }
    catch {
      resolve(false);
    }
  });
}
export function stationMap(station: Place) {
  return hasCoordinates(station) ? { latitude: station.latitude, longitude: station.longitude,
    markers: [{ id: 1, latitude: station.latitude, longitude: station.longitude, title: station.name }] } : null;
}
