import { AnimatePresence, motion } from 'motion/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ball, Club, CourseData, GameState, ShotTelemetry, Vector2 } from './types';

// --- Constants ---
const BALL_RADIUS = 6;
const HOLE_RADIUS = 14;
const ROUGH_FRICTION = 0.982;
const FAIRWAY_FRICTION = 0.99;
const GREEN_FRICTION = 0.997;
const BUNKER_FRICTION = 0.94;
const MAX_POWER = 100;

const CLUBS: Club[] = [
  { id: 'driver', name: 'Driver', powerMultiplier: 0.18, maxDistance: 310 },
  { id: '3wood', name: '3-Wood', powerMultiplier: 0.15, maxDistance: 270 },
  { id: '7iron', name: '7-Iron', powerMultiplier: 0.12, maxDistance: 190 },
  { id: 'wedge', name: 'P-Wedge', powerMultiplier: 0.11, maxDistance: 130 },
  { id: 'putter', name: 'Putter', powerMultiplier: 0.10, maxDistance: 50 },
];

// --- Sound Engine Class ---
class GolfAudioEngine {
  private ctx: AudioContext | null = null;
  private rollingOsc: OscillatorNode | null = null;
  private rollingGain: GainNode | null = null;

  init() {
    if (this.ctx) return;
    this.ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
  }

  private getContext() {
    if (!this.ctx) this.init();
    return this.ctx!;
  }

  playHit(x: number, canvasWidth: number, power: number) {
    const ctx = this.getContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const panner = ctx.createPanner();

    // Spatial Panning
    panner.positionX.value = (x / (canvasWidth || 800)) * 2 - 1;
    
    osc.type = 'square';
    osc.frequency.setValueAtTime(150 + power * 2, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(40, ctx.currentTime + 0.15);

    gain.gain.setValueAtTime(Math.min(power / 100 * 0.3, 0.4), ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15);

    osc.connect(gain);
    gain.connect(panner);
    panner.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  }

  startRolling(x: number, canvasWidth: number, velocity: number) {
    const ctx = this.getContext();
    if (this.rollingOsc) return;

    this.rollingOsc = ctx.createOscillator();
    this.rollingGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    const panner = ctx.createPanner();

    this.rollingOsc.type = 'triangle';
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(400, ctx.currentTime);
    
    panner.positionX.value = (x / (canvasWidth || 800)) * 2 - 1;
    this.rollingGain.gain.setValueAtTime(0, ctx.currentTime);

    this.rollingOsc.connect(filter);
    filter.connect(this.rollingGain);
    this.rollingGain.connect(panner);
    panner.connect(ctx.destination);

    this.rollingOsc.start();
    this.updateRolling(x, canvasWidth, velocity);
  }

  updateRolling(x: number, canvasWidth: number, velocity: number) {
    if (!this.rollingGain || !this.ctx) return;
    const vol = Math.min(velocity / 15, 0.08);
    this.rollingGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.05);
    if (this.rollingOsc) {
      this.rollingOsc.frequency.setTargetAtTime(80 + velocity * 10, this.ctx.currentTime, 0.1);
    }
  }

  stopRolling() {
    if (this.rollingOsc) {
      this.rollingOsc.stop();
      this.rollingOsc = null;
      this.rollingGain = null;
    }
  }

  playHole(x: number, canvasWidth: number) {
    const ctx = this.getContext();
    const panner = ctx.createPanner();
    panner.positionX.value = (x / (canvasWidth || 800)) * 2 - 1;

    // "Clink" sound
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(800, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(200, ctx.currentTime + 0.3);
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
    osc.connect(gain);
    gain.connect(panner);
    panner.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);

    // Subtle drop sound
    const drop = ctx.createOscillator();
    const dropGain = ctx.createGain();
    drop.type = 'triangle';
    drop.frequency.setValueAtTime(100, ctx.currentTime);
    dropGain.gain.setValueAtTime(0.15, ctx.currentTime);
    dropGain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.2);
    drop.connect(dropGain);
    dropGain.connect(panner);
    drop.start();
    drop.stop(ctx.currentTime + 0.2);
  }
}

const audioEngine = new GolfAudioEngine();

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [gameState, setGameState] = useState<GameState>('READY');
  const [score, setScore] = useState(0);
  const [holeIndex, setHoleIndex] = useState(1);
  const [power, setPower] = useState(0);
  const [selectedClub, setSelectedClub] = useState<Club>(CLUBS[0]);
  const [canvasDim, setCanvasDim] = useState({ w: 0, h: 0 });
  
  // Performance Tracking
  const [roundShots, setRoundShots] = useState(0);
  const [roundDistance, setRoundDistance] = useState(0);
  
  const [course, setCourse] = useState<CourseData>({
    name: "CYBER-PINES GC",
    hole: 1,
    par: 4,
    windSpeed: 2.0,
    windDirection: "N (0°)",
    windAngle: 0,
    hazards: []
  });

  const [telemetry, setTelemetry] = useState<ShotTelemetry>({
    ballSpeed: 0,
    launchAngle: 12.4,
    spinRate: 2420,
    smashFactor: 1.49,
    distanceToHole: 0
  });

  const ball = useRef<Ball>({ x: 0, y: 0, vx: 0, vy: 0 });
  const hole = useRef<Vector2>({ x: 0, y: 0 });
  const mouse = useRef<Vector2>({ x: 0, y: 0 });

  // Handle Resizing
  useEffect(() => {
    if (!containerRef.current) return;
    const obs = new ResizeObserver((entries) => {
      for (let entry of entries) {
        setCanvasDim({ 
          w: Math.floor(entry.contentRect.width), 
          h: Math.floor(entry.contentRect.height) 
        });
      }
    });
    obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, []);

  const generateCourse = useCallback((idx: number, w: number, h: number) => {
    // Distance varies slightly
    const startX = w * 0.1 + Math.random() * w * 0.1;
    const startY = h * 0.3 + Math.random() * h * 0.4;
    const endX = w * 0.7 + Math.random() * w * 0.2;
    const endY = h * 0.3 + Math.random() * h * 0.4;

    const angle = Math.floor(Math.random() * 360);
    const directions = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const dirStr = directions[Math.floor(((angle + 22.5) % 360) / 45)];
    
    // Difficulty increases after round 5
    const difficultyMultiplier = idx > 5 ? 1 + (idx - 5) * 0.2 : 1;
    const windSpeed = Math.floor((Math.random() * 5 + 2) * difficultyMultiplier * 10) / 10;
    
    const hazards: Hazard[] = [];
    const numHazards = Math.floor(Math.random() * 2) + Math.min(Math.floor(idx / 3), 3);
    
    for (let i = 0; i < numHazards; i++) {
      const type = Math.random() > 0.3 ? 'BUNKER' : 'WATER';
      hazards.push({
        x: w * 0.3 + Math.random() * w * 0.4,
        y: h * 0.2 + Math.random() * (h * 0.6),
        r: type === 'BUNKER' ? 40 + Math.random() * 40 : 50 + Math.random() * 30,
        type: type as 'BUNKER' | 'WATER'
      });
    }

    return {
      ballStart: { x: startX, y: startY },
      holeStart: { x: endX, y: endY },
      data: {
        name: idx > 5 ? "PRO-SWING ELITE" : "CYBER-PINES GC",
        hole: idx,
        par: 4,
        windSpeed,
        windDirection: `${dirStr} (${angle}°)`,
        windAngle: angle,
        hazards
      }
    };
  }, []);

  const resetLevel = useCallback(() => {
    if (canvasDim.w === 0) return;
    const newCourse = generateCourse(holeIndex, canvasDim.w, canvasDim.h);
    
    ball.current = { ...newCourse.ballStart, vx: 0, vy: 0 };
    hole.current = newCourse.holeStart;
    setCourse(newCourse.data);
    setGameState('READY');
    setPower(0);
    setRoundShots(0);
    setRoundDistance(0);
    audioEngine.stopRolling();
  }, [canvasDim, holeIndex, generateCourse]);

  useEffect(() => {
    if (canvasDim.w > 0) resetLevel();
  }, [canvasDim, resetLevel]);

  const nextHole = () => {
    setHoleIndex(idx => idx + 1);
    setScore(s => s + 1);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || canvasDim.w === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationFrameId: number;

    const update = () => {
      const windRad = (course.windAngle * Math.PI) / 180;
      const windForceX = Math.cos(windRad) * course.windSpeed * 0.0005;
      const windForceY = Math.sin(windRad) * course.windSpeed * 0.0005;

      if (gameState === 'MOVING') {
        ball.current.vx += windForceX;
        ball.current.vy += windForceY;

        const oldX = ball.current.x;
        const oldY = ball.current.y;
        ball.current.x += ball.current.vx;
        ball.current.y += ball.current.vy;
        
        const distTravelled = Math.hypot(ball.current.x - oldX, ball.current.y - oldY);
        setRoundDistance(d => d + (distTravelled * 0.4));
        
        // Terrain Physics (Dynamic Friction)
        const distToHole = Math.hypot(ball.current.x - hole.current.x, ball.current.y - hole.current.y);
        let currentFriction = ROUGH_FRICTION; // Most of level is rough

        // Large fairway area in the middle (conceptual)
        const dxCenter = ball.current.x - canvasDim.w / 2;
        const dyCenter = ball.current.y - canvasDim.h / 2;
        const inFairway = Math.pow(dxCenter / (canvasDim.w * 0.45), 2) + Math.pow(dyCenter / (canvasDim.h * 0.35), 2) < 1;
        
        if (distToHole < 85) {
          currentFriction = GREEN_FRICTION;
        } else if (inFairway) {
          currentFriction = FAIRWAY_FRICTION;
        }

        // Hazard detection (overrides standard terrain)
        for (const hazard of course.hazards) {
          const distToHazard = Math.hypot(ball.current.x - hazard.x, ball.current.y - hazard.y);
          if (distToHazard < hazard.r) {
            if (hazard.type === 'WATER') {
              // Water hazard: Reset to ready position
              setGameState('READY');
              audioEngine.stopRolling();
              resetLevel();
              return;
            } else {
              currentFriction = BUNKER_FRICTION;
            }
          }
        }

        ball.current.vx *= currentFriction;
        ball.current.vy *= currentFriction;

        const velocity = Math.hypot(ball.current.vx, ball.current.vy);
        audioEngine.updateRolling(ball.current.x, canvasDim.w, velocity);

        setTelemetry(prev => ({
          ...prev,
          ballSpeed: Math.round(velocity * 12.5 * 10) / 10,
          distanceToHole: Math.round(Math.hypot(ball.current.x - hole.current.x, ball.current.y - hole.current.y) * 0.4 * 10) / 10
        }));

        const dist = Math.hypot(ball.current.x - hole.current.x, ball.current.y - hole.current.y);
        if (dist < HOLE_RADIUS) {
          setGameState('HOLE');
          audioEngine.stopRolling();
          audioEngine.playHole(ball.current.x, canvasDim.w);
          ball.current.vx = 0;
          ball.current.vy = 0;
        }

        if (velocity < 0.05) {
          setGameState('READY');
          audioEngine.stopRolling();
        }

        if (ball.current.x < BALL_RADIUS) { ball.current.x = BALL_RADIUS; ball.current.vx *= -0.6; }
        if (ball.current.x > canvasDim.w - BALL_RADIUS) { ball.current.x = canvasDim.w - BALL_RADIUS; ball.current.vx *= -0.6; }
        if (ball.current.y < BALL_RADIUS) { ball.current.y = BALL_RADIUS; ball.current.vy *= -0.6; }
        if (ball.current.y > canvasDim.h - BALL_RADIUS) { ball.current.y = canvasDim.h - BALL_RADIUS; ball.current.vy *= -0.6; }
      }

      draw();
      animationFrameId = requestAnimationFrame(update);
    };

    const draw = () => {
      ctx.clearRect(0, 0, canvasDim.w, canvasDim.h);
      
      // Grass Background (Deep Rough)
      ctx.fillStyle = '#064e3b'; 
      ctx.fillRect(0, 0, canvasDim.w, canvasDim.h);

      // Fairway Visual (More organic shape)
      ctx.fillStyle = '#14532d';
      ctx.beginPath();
      // Draw multiple overlapping ellipses for a more natural fairway path
      ctx.ellipse(canvasDim.w * 0.35, canvasDim.h * 0.5, canvasDim.w * 0.28, canvasDim.h * 0.32, 0.2, 0, Math.PI * 2);
      ctx.ellipse(canvasDim.w * 0.65, canvasDim.h * 0.5, canvasDim.w * 0.28, canvasDim.h * 0.32, -0.2, 0, Math.PI * 2);
      ctx.ellipse(canvasDim.w * 0.5, canvasDim.h * 0.5, canvasDim.w * 0.35, canvasDim.h * 0.4, 0, 0, Math.PI * 2);
      ctx.fill();

      // Lush Greenery (Denser Grass Texture)
      const grassColors = [
        'rgba(22, 101, 52, 0.7)', 
        'rgba(21, 128, 61, 0.6)', 
        'rgba(16, 185, 129, 0.4)',
        'rgba(101, 163, 13, 0.3)',
        'rgba(132, 204, 22, 0.2)'
      ];
      for (let i = 0; i < 2000; i++) {
         const x = (i * 277.5) % canvasDim.w;
         const y = (i * 179.3) % canvasDim.h;
         ctx.strokeStyle = grassColors[i % 5];
         ctx.lineWidth = 1;
         ctx.beginPath();
         ctx.moveTo(x, y);
         // Staggered blades for organic feel
         const h = 1 + Math.random() * 4;
         ctx.lineTo(x + (Math.random() - 0.5), y - h);
         ctx.stroke();

         // Add occasionally a "tuft" or "clover"
         if (i % 50 === 0) {
            ctx.fillStyle = 'rgba(16, 185, 129, 0.2)';
            ctx.beginPath();
            ctx.arc(x, y, 2, 0, Math.PI * 2);
            ctx.fill();
         }
      }

      // Hazards
      course.hazards.forEach(hazard => {
        ctx.save();
        if (hazard.type === 'BUNKER') {
          // Inner glow / shadow for depth
          ctx.beginPath();
          ctx.arc(hazard.x, hazard.y, hazard.r, 0, Math.PI * 2);
          const bGrad = ctx.createRadialGradient(hazard.x, hazard.y, 0, hazard.x, hazard.y, hazard.r);
          bGrad.addColorStop(0, '#fef3c7'); // Amber 100
          bGrad.addColorStop(1, '#d97706'); // Amber 600
          ctx.fillStyle = bGrad;
          ctx.fill();
          
          // Edging
          ctx.strokeStyle = 'rgba(0,0,0,0.1)';
          ctx.lineWidth = 2;
          ctx.stroke();

          // Sand specks
          ctx.fillStyle = 'rgba(0,0,0,0.08)';
          for(let j=0; j<35; j++) {
            const rx = hazard.x + (Math.random()-0.5) * hazard.r * 1.6;
            const ry = hazard.y + (Math.random()-0.5) * hazard.r * 1.6;
            if(Math.hypot(rx - hazard.x, ry - hazard.y) < hazard.r) {
              ctx.fillRect(rx, ry, 1, 1);
            }
          }
        } else {
          ctx.beginPath();
          ctx.arc(hazard.x, hazard.y, hazard.r, 0, Math.PI * 2);
          const wGrad = ctx.createRadialGradient(hazard.x, hazard.y, hazard.r * 0.1, hazard.x, hazard.y, hazard.r);
          wGrad.addColorStop(0, '#1d4ed8'); // Blue 700
          wGrad.addColorStop(1, '#1e3a8a'); // Blue 900
          ctx.fillStyle = wGrad;
          ctx.fill();
          
          // Water ripples
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(hazard.x, hazard.y, hazard.r * 0.7, -0.4, 2.4);
          ctx.stroke();
        }
        ctx.restore();
      });

      // Green Visual (Putting area)
      ctx.fillStyle = 'rgba(52, 211, 153, 0.4)'; // Emerald 400
      ctx.beginPath();
      ctx.arc(hole.current.x, hole.current.y, 85, 0, Math.PI * 2);
      ctx.fill();
      
      ctx.setLineDash([6, 12]);
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(hole.current.x, hole.current.y, 85, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Hole
      ctx.beginPath();
      ctx.arc(hole.current.x, hole.current.y, HOLE_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Flagstick
      ctx.beginPath();
      ctx.moveTo(hole.current.x, hole.current.y);
      ctx.lineTo(hole.current.x, hole.current.y - 45);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(hole.current.x, hole.current.y - 45);
      ctx.lineTo(hole.current.x + 18, hole.current.y - 35);
      ctx.lineTo(hole.current.x, hole.current.y - 25);
      ctx.closePath();
      ctx.fill();

      // Aim Assist (Removed "light till target" as requested)
      if (gameState === 'AIMING') {
        const dx = ball.current.x - mouse.current.x;
        const dy = ball.current.y - mouse.current.y;
        
        // No visual line for real golf feel
      }

      // Ball
      ctx.beginPath();
      ctx.arc(ball.current.x, ball.current.y, BALL_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    update();
    return () => cancelAnimationFrame(animationFrameId);
  }, [gameState, course, canvasDim]);

  const handleMouseDown = () => {
    if (gameState !== 'READY') return;
    audioEngine.init();
    setGameState('AIMING');
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    mouse.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    
    if (gameState === 'AIMING') {
      const dist = Math.hypot(mouse.current.x - ball.current.x, mouse.current.y - ball.current.y);
      setPower(Math.min(Math.round(dist / 2.5), MAX_POWER));
    }
  };

  const handleMouseUp = () => {
    if (gameState !== 'AIMING') return;
    
    const dx = ball.current.x - mouse.current.x;
    const dy = ball.current.y - mouse.current.y;
    
    ball.current.vx = dx * selectedClub.powerMultiplier;
    ball.current.vy = dy * selectedClub.powerMultiplier;
    
    const currentPower = Math.hypot(dx, dy) / 2;
    audioEngine.playHit(ball.current.x, canvasDim.w, Math.min(currentPower, 100));
    audioEngine.startRolling(ball.current.x, canvasDim.w, Math.hypot(ball.current.vx, ball.current.vy));
    
    setRoundShots(s => s + 1);
    setGameState('MOVING');
  };

  return (
    <div className="w-full h-screen bg-[#0f172a] text-slate-100 font-sans flex flex-col overflow-hidden relative select-none">
      <header className="h-20 border-b border-slate-800 bg-[#1e293b]/50 backdrop-blur-md flex items-center justify-between px-8 z-10 shrink-0">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 bg-[#10b981] rounded-lg flex items-center justify-center text-white font-black shadow-[0_0_15px_rgba(16,185,129,0.4)]">G</div>
          <div>
            <h1 className="text-xl font-black tracking-tighter uppercase leading-none">SAMBI <span className="text-[#10b981]">Pro-Swing 360</span></h1>
            <p className="text-[10px] text-slate-400 uppercase tracking-[0.2em]">Precision Simulator v5.0.0</p>
          </div>
        </div>
        <div className="flex gap-10">
          <div className="text-center border-r border-slate-700 pr-10 hidden lg:block">
            <p className="text-[10px] uppercase text-slate-400 font-bold tracking-widest">Course</p>
            <p className="text-lg font-mono font-bold text-[#10b981]">{course.name}</p>
          </div>
          <div className="text-center border-r border-slate-700 pr-10">
            <p className="text-[10px] uppercase text-slate-400 font-bold tracking-widest">Hole / Par</p>
            <p className="text-lg font-mono font-bold">{course.hole} / {course.par}</p>
          </div>
          <div className="text-center">
            <p className="text-[10px] uppercase text-slate-400 font-bold tracking-widest">Score</p>
            <p className="text-lg font-mono font-bold">-{score}</p>
          </div>
        </div>
      </header>

      <main className="flex-1 flex p-6 gap-6 relative min-h-0 bg-[#0a1510]">
        <aside className="w-64 hidden xl:flex flex-col gap-4 z-10">
          <motion.div initial={{ x: -20, opacity: 0 }} animate={{ x: 0, opacity: 1 }} className="bg-[#1e293b]/80 backdrop-blur-md border border-slate-700 rounded-xl p-4 shadow-xl">
            <h3 className="text-[10px] uppercase text-slate-400 mb-3 font-bold">Environment</h3>
            <div className="space-y-3">
              <div className="flex justify-between items-center"><span className="text-xs text-slate-300">Wind Speed</span><span className="text-sm font-mono text-[#10b981]">{course.windSpeed} MPH</span></div>
              <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden"><motion.div animate={{ width: `${Math.min((course.windSpeed / 15) * 100, 100)}%` }} className="bg-[#10b981] h-full" /></div>
              <div className="flex justify-between items-center"><span className="text-xs text-slate-300">Direction</span><span className="text-sm font-mono">{course.windDirection}</span></div>
            </div>
          </motion.div>
          <motion.div initial={{ x: -20, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ delay: 0.1 }} className="bg-[#1e293b]/80 backdrop-blur-md border border-slate-700 rounded-xl p-4 flex-1 shadow-xl overflow-y-auto">
            <h3 className="text-[10px] uppercase text-slate-400 mb-3 font-bold">Equipment</h3>
            <div className="space-y-1.5">
              {CLUBS.map((club) => (
                <button 
                  key={club.id} 
                  onClick={() => setSelectedClub(club)}
                  disabled={gameState !== 'READY'}
                  className={`w-full p-2.5 rounded-lg flex justify-between items-center transition-all group ${
                    selectedClub.id === club.id 
                      ? 'bg-[#10b981]/15 border border-[#10b981]/50 text-[#10b981] shadow-[0_0_15px_rgba(16,185,129,0.1)]' 
                      : 'hover:bg-slate-800 text-slate-400 border border-transparent'
                  } ${gameState !== 'READY' && 'opacity-60 cursor-not-allowed'}`}
                >
                  <div className="text-left">
                    <p className="text-xs font-black uppercase tracking-tighter">{club.name}</p>
                    <p className="text-[9px] opacity-60">Max {club.maxDistance} YDS</p>
                  </div>
                  {selectedClub.id === club.id && (
                    <motion.span layoutId="active-indicator" className="material-symbols-outlined text-sm">check_circle</motion.span>
                  )}
                </button>
              ))}
            </div>
            
            <h3 className="text-[10px] uppercase text-slate-400 mt-6 mb-3 font-bold">Course Info</h3>
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, i) => (
                 <div key={i} className={`flex items-center gap-3 p-2 rounded-lg transition-colors ${holeIndex === i + 1 ? 'bg-[#10b981]/20 text-[#10b981]' : 'opacity-40'}`}>
                    <div className={`w-2 h-2 rounded-full ${holeIndex > i + 1 ? 'bg-[#10b981]' : 'bg-slate-600'}`} />
                    <span className="text-xs font-bold">Hole {i + 1}</span>
                    {holeIndex > i + 1 && <span className="ml-auto text-[10px] opacity-60">PASS</span>}
                 </div>
              ))}
              {holeIndex > 5 && (
                 <div className="p-2 bg-emerald-950/40 rounded-lg border border-emerald-500/30">
                    <p className="text-[10px] uppercase text-emerald-400 font-bold mb-1">Elite Stages</p>
                    <p className="text-[9px] text-emerald-300 leading-tight">Difficulty scaling enabled. Increased wind and hazards.</p>
                 </div>
              )}
            </div>
          </motion.div>
        </aside>

        <section ref={containerRef} className="flex-1 relative bg-transparent rounded-2xl border-4 border-slate-800 shadow-2xl overflow-hidden flex items-center justify-center">
          <canvas 
            ref={canvasRef}
            width={canvasDim.w}
            height={canvasDim.h}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            className="cursor-crosshair absolute inset-0"
          />
          
          <div className="absolute inset-0 pointer-events-none shadow-[inset_0_0_150px_rgba(0,0,0,0.6)]"></div>

          <AnimatePresence>
            {gameState === 'HOLE' && (
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 bg-[#0f172a]/95 backdrop-blur-xl z-20 flex flex-col items-center justify-center p-12">
                <motion.div initial={{ y: -50, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="flex flex-col items-center mb-12">
                   <div className="text-[#10b981] text-7xl font-black italic tracking-tighter mb-2 uppercase">
                     {holeIndex === 5 ? 'Qualifying Complete!' : 'Hole Complete!'}
                   </div>
                   <div className="h-1 w-32 bg-[#10b981] rounded-full" />
                   {holeIndex === 5 && (
                     <p className="text-slate-400 mt-4 font-black uppercase tracking-[0.4em] animate-pulse">Advanced Tour Unlocked</p>
                   )}
                </motion.div>

                <div className="grid grid-cols-2 gap-8 w-full max-w-md mb-12">
                   <motion.div initial={{ x: -30, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ delay: 0.2 }} className="bg-slate-800/50 border border-slate-700 p-6 rounded-2xl text-center">
                      <p className="text-[10px] uppercase text-slate-400 font-black mb-1">Shots Taken</p>
                      <p className="text-4xl font-mono font-bold text-white">{roundShots}</p>
                   </motion.div>
                   <motion.div initial={{ x: 30, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ delay: 0.3 }} className="bg-slate-800/50 border border-slate-700 p-6 rounded-2xl text-center">
                      <p className="text-[10px] uppercase text-slate-400 font-black mb-1">Total Distance</p>
                      <p className="text-4xl font-mono font-bold text-[#10b981]">{Math.round(roundDistance)} <span className="text-xs">YDS</span></p>
                   </motion.div>
                </div>

                <motion.button 
                   initial={{ y: 50, opacity: 0 }} 
                   animate={{ y: 0, opacity: 1 }} 
                   transition={{ delay: 0.4 }}
                   onClick={nextHole} 
                   className="px-16 py-5 bg-[#10b981] text-white rounded-full font-black uppercase tracking-[0.3em] shadow-[0_0_50px_rgba(16,185,129,0.3)] hover:bg-[#059669] transition-all text-lg"
                >
                  {holeIndex === 5 ? 'Continue to Pro Rounds' : 'Proceed to Next Hole'}
                </motion.button>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="absolute top-4 left-4 bg-black/60 backdrop-blur-md px-3 py-1 rounded border border-slate-700 text-[9px] uppercase tracking-widest text-[#10b981] font-bold">
            LIVE SIMULATION FEED // {course.name}
          </div>
        </section>

        <aside className="w-64 hidden xl:flex flex-col gap-4 z-10">
          <motion.div initial={{ x: 20, opacity: 0 }} animate={{ x: 0, opacity: 1 }} className="bg-[#1e293b]/80 backdrop-blur-md border border-slate-700 rounded-xl p-4 shadow-xl">
            <h3 className="text-[10px] uppercase text-slate-400 mb-3 font-bold">Shot Telemetry</h3>
            <div className="space-y-4">
              <div className="text-center p-3 bg-slate-900/60 rounded-lg border border-slate-800">
                <p className="text-[10px] uppercase text-slate-500">Momentum</p>
                <p className="text-2xl font-black text-white">{telemetry.ballSpeed} <span className="text-xs font-normal text-slate-500 uppercase">MPH</span></p>
              </div>
              <div className="p-3 bg-slate-900/60 rounded-lg border border-slate-800 text-center">
                <p className="text-[10px] uppercase text-slate-500">Round Shots</p>
                <p className="text-xl font-bold text-[#10b981]">{roundShots}</p>
              </div>
            </div>
          </motion.div>
          <motion.div initial={{ x: 20, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ delay: 0.1 }} className="bg-[#10b981] rounded-xl p-5 text-[#0f172a] shadow-[0_10px_30px_rgba(16,185,129,0.3)]">
            <h3 className="text-[10px] font-black uppercase tracking-widest mb-4">Elite Pro Tour</h3>
            <div className="space-y-3 text-xs font-bold">
              <div className="flex justify-between border-b border-[#0f172a]/10 pb-2"><span>Tour Average</span><span>-14</span></div>
              <div className="flex justify-between opacity-80 underline italic"><span>YOU (ROUND {holeIndex})</span><span>-{score}</span></div>
            </div>
          </motion.div>
        </aside>
      </main>

      <footer className="h-24 bg-[#1e293b] border-t border-slate-700 px-8 flex items-center gap-12 z-10 shrink-0">
        <div className="flex flex-col gap-2 flex-1 max-w-md hidden md:flex">
          <div className="flex justify-between text-[10px] uppercase font-bold text-slate-400">
            <span>Power Output</span>
            <span className={power > 0 ? "text-[#10b981]" : "text-white"}>{power}%</span>
          </div>
          <div className="h-4 w-full bg-slate-900 rounded-full border border-slate-700 relative overflow-hidden p-0.5">
            <motion.div animate={{ width: `${power}%` }} className="h-full bg-gradient-to-r from-emerald-600 to-[#10b981] rounded-full" />
          </div>
        </div>
        
        <div className="flex items-center gap-4 mx-auto md:mx-0">
          <button onClick={resetLevel} className="h-12 px-6 bg-slate-800 border border-slate-600 rounded-full text-[10px] font-bold uppercase tracking-widest hover:bg-slate-700 transition-colors">Restart Hole</button>
          <div className={`h-14 px-10 rounded-full text-xs font-black uppercase tracking-widest flex items-center justify-center transition-all shadow-[0_0_20px_rgba(16,185,129,0.2)] ${gameState === 'READY' ? 'bg-[#10b981] text-white' : 'bg-slate-700 text-slate-500'}`}>
            {gameState === 'AIMING' ? 'Aiming...' : gameState === 'MOVING' ? 'Tracking...' : 'Strike Ready'}
          </div>
        </div>

        <div className="flex items-center gap-6 pl-6 border-l border-slate-700 ml-auto hidden sm:flex">
          <div className="text-right">
            <p className="text-[10px] text-slate-500 font-bold uppercase">Distance</p>
            <p className="text-2xl font-mono font-bold">{telemetry.distanceToHole} YDS</p>
          </div>
          <span className="material-symbols-outlined text-[#10b981] text-4xl">sports_golf</span>
        </div>
      </footer>
    </div>
  );
}
