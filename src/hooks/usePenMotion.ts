import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createInitialSnapshot } from '../engine/initialSnapshot';
import { PenMotionPipeline } from '../engine/PenMotionPipeline';
import type { HandLanguage, Snapshot, Stroke } from '../types';

const NO_STROKES: Stroke[] = [];

export interface PenMotionActions {
  start: () => void;
  pauseResume: () => void;
  stop: () => void;
  reset: () => void;
  selectCamera: (deviceId: string) => void;
  retryAI: () => void;
  retryVision: () => void;
  correctSlot: (id: number, text: string) => boolean;
  setLanguage: (language: HandLanguage) => void;
}

export interface PenMotionApi {
  snapshot: Snapshot;
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  actions: PenMotionActions;
  getStrokes: () => Stroke[];
  getActiveStroke: () => Stroke | null;
}

export function usePenMotion(): PenMotionApi {
  const [snapshot, setSnapshot] = useState<Snapshot>(() => createInitialSnapshot());
  const pipelineRef = useRef<PenMotionPipeline | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const pipeline = new PenMotionPipeline(setSnapshot);
    pipelineRef.current = pipeline;
    pipeline.attachVideo(videoRef.current);
    pipeline.attachCanvas(canvasRef.current);
    pipeline.initEngines();
    return () => {
      pipeline.dispose();
      if (pipelineRef.current === pipeline) pipelineRef.current = null;
    };
  }, []);

  const start = useCallback(() => {
    void pipelineRef.current?.start();
  }, []);
  const pauseResume = useCallback(() => {
    pipelineRef.current?.pauseResume();
  }, []);
  const stop = useCallback(() => {
    pipelineRef.current?.stop();
  }, []);
  const reset = useCallback(() => {
    pipelineRef.current?.reset();
  }, []);
  const selectCamera = useCallback((deviceId: string) => {
    void pipelineRef.current?.selectCamera(deviceId);
  }, []);
  const retryAI = useCallback(() => {
    void pipelineRef.current?.retryAI();
  }, []);
  const retryVision = useCallback(() => {
    pipelineRef.current?.retryVision();
  }, []);
  const correctSlot = useCallback((id: number, text: string): boolean => {
    return pipelineRef.current?.correctSlot(id, text) ?? false;
  }, []);
  const setLanguage = useCallback((language: HandLanguage) => {
    pipelineRef.current?.setLanguage(language);
  }, []);
  const getStrokes = useCallback((): Stroke[] => {
    return pipelineRef.current?.getStrokes() ?? NO_STROKES;
  }, []);
  const getActiveStroke = useCallback((): Stroke | null => {
    return pipelineRef.current?.getActiveStroke() ?? null;
  }, []);

  return {
    snapshot,
    videoRef,
    canvasRef,
    actions: {
      start,
      pauseResume,
      stop,
      reset,
      selectCamera,
      retryAI,
      retryVision,
      correctSlot,
      setLanguage,
    },
    getStrokes,
    getActiveStroke,
  };
}
