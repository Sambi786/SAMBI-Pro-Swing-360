/**
 * SAMBI Pro-Swing 360 Types
 */

export type GameState = 'READY' | 'AIMING' | 'MOVING' | 'HOLE';

export interface Vector2 {
  x: number;
  y: number;
}

export interface Hazard extends Vector2 {
  r: number;
  type: 'BUNKER' | 'WATER';
}

export interface Club {
  id: string;
  name: string;
  powerMultiplier: number;
  maxDistance: number;
}

export interface Ball extends Vector2 {
  vx: number;
  vy: number;
}

export interface CourseData {
  name: string;
  hole: number;
  par: number;
  windSpeed: number;
  windDirection: string;
  windAngle: number; // in degrees
  hazards: Hazard[];
}

export interface ShotTelemetry {
  ballSpeed: number;
  launchAngle: number;
  spinRate: number;
  smashFactor: number;
  distanceToHole: number;
}
