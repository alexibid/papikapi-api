import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PipelineService } from './pipeline.service.js';

const SCRIPTS = {
  blenderRunner: '../../scripts/shared/common/blender-runner.js',
  trainingRefs: '../../scripts/shared/common/training-references.js',
  workspacePaths: '../../scripts/shared/common/workspace-paths.js',
  artEyeFinder: '../../scripts/stage-3/art-eye-finder.js',
  booklet: '../../scripts/stage-4/booklet.js',
  pageTextures: '../../scripts/stage-4/page-textures.js',
  assemblyBuilder: '../../scripts/stage-5/assembly-builder.js',
  faceColour: '../../scripts/stage-5/face-colour-assigner.js',
  glbColour: '../../scripts/stage-5/glb-colour-reader.js',
} as const;

const MM_PER_METRE = 1000;

export interface BuildKitPayload {
  readonly id?: string;
  readonly modelBase64: string;
  readonly artBase64: string;
  readonly displayName?: string | { readonly pt?: string; readonly en?: string };
  readonly subject?: string;
  readonly idempotencyKey?: string;
}

export interface BuildKitContext {
  readonly sub: string;
  readonly idempotencyKey: string;
}

export interface BuildKitResponse {
  readonly success: true;
  readonly jobId: string;
  readonly modelMimeType: 'model/gltf-binary';
  readonly modelBase64: string;
  readonly pdfMimeType: 'application/pdf';
  readonly pdfBase64: string;
  readonly assemblyPlan: unknown;
}

interface BlenderConfig {
  readonly executable: string;
  readonly script?: string;
  readonly bake_script?: string;
  readonly apply_script?: string;
  readonly unfold_script?: string;
  readonly render_script?: string;
}

interface NetDocument {
  readonly dimensionsMm: readonly number[];
  readonly meshScale: number;
  readonly pieces: readonly { readonly isPlinth?: boolean }[];
}

interface PipelineRuntime {
  readonly BlenderRunner: { run<T>(blender: BlenderConfig, scriptName: string, settings: object): T };
  readonly TrainingReferences: { find(query: string): { readonly item: { readonly body?: string } } | null };
  readonly WorkspacePaths: { readonly appRoot: string };
  readonly ArtEyeFinder: { withArtEye<T>(artCutout: string, settings: unknown, use: (files: Record<string, unknown>) => T): T };
  readonly Booklet: {
    build(net: NetDocument, renders: unknown, settings: unknown, texts: unknown, model: { readonly name: string; readonly dimensions: string }, outputPath: string, bakePages: unknown): Promise<unknown>;
  };
  readonly PageTextures: new (source: Record<string, unknown>) => { readonly bake: unknown; discard(): void };
  readonly AssemblyBuilder: {
    faceGeometries(source: NetDocument): unknown;
    compose(source: NetDocument, geometries: unknown, colours: unknown, parameters: unknown): unknown;
  };
  readonly FaceColourAssigner: { assign(geometries: unknown, triangles: unknown): unknown };
  readonly GlbColourReader: { read(glbPath: string, scale: number): Promise<unknown> };
}

type WorkPaths = Readonly<Record<
  'detailedGlb' | 'artFile' | 'simplifyJson' | 'simplifyGlb' | 'trellisAtlas' |
  'atlasImage' | 'atlasUv' | 'texturizedGlb' | 'plinthGlb' | 'plinthJson' |
  'netJson' | 'rendersDir' | 'rendersJson' | 'texturesDir' | 'pdfPath',
  string
>>;

@Injectable()
export class KitBuilderService {
  private readonly inFlightJobs = new Map<string, Promise<BuildKitResponse>>();
  private readonly completedJobs = new Map<string, BuildKitResponse>();

  constructor(@Inject(PipelineService) private readonly pipelineService: PipelineService) {}

  public async buildKit(payload: BuildKitPayload, context: BuildKitContext): Promise<BuildKitResponse> {
    const modelBytes = this.decodeBase64(payload.modelBase64, 'modelBase64');
    const artBytes = this.decodeBase64(payload.artBase64, 'artBase64');
    const key = `${context.sub}:build-kit:${context.idempotencyKey}`;

    const completed = this.completedJobs.get(key);
    if (completed) return completed;
    const inFlight = this.inFlightJobs.get(key);
    if (inFlight) return inFlight;

    const promise = this.executeBuild(payload, modelBytes, artBytes).then(
      (result) => { this.completedJobs.set(key, result); this.inFlightJobs.delete(key); return result; },
      (err: unknown) => { this.inFlightJobs.delete(key); throw err; },
    );
    this.inFlightJobs.set(key, promise);
    return promise;
  }

  private async executeBuild(payload: BuildKitPayload, modelBytes: Buffer, artBytes: Buffer): Promise<BuildKitResponse> {
    const jobId = this.createJobId(payload.id);
    const workDir = join(tmpdir(), jobId);
    const paths = this.buildPaths(workDir);
    mkdirSync(workDir, { recursive: true });

    try {
      writeFileSync(paths.detailedGlb, modelBytes);
      writeFileSync(paths.artFile, artBytes);
      const runtime = await this.loadRuntime();
      this.runStage3(runtime, payload, paths);
      await this.runStage4(runtime, payload, paths);
      const assemblyPlan = await this.runStage5(runtime, paths);
      return {
        success: true,
        jobId,
        modelMimeType: 'model/gltf-binary',
        modelBase64: readFileSync(paths.plinthGlb).toString('base64'),
        pdfMimeType: 'application/pdf',
        pdfBase64: readFileSync(paths.pdfPath).toString('base64'),
        assemblyPlan,
      };
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  private runStage3(runtime: PipelineRuntime, payload: BuildKitPayload, paths: WorkPaths): void {
    const simplify = this.pipelineService.getStep('s3-step-1');
    const trellisAtlas = this.pipelineService.getStep('s3-step-2');
    const atlas = this.pipelineService.getStep('s3-step-3');
    const texturize = this.pipelineService.getStep('s3-step-4');
    const plinth = this.pipelineService.getStep('s3-step-5');
    const simplifyBlender = simplify['blender'] as BlenderConfig;
    const eyes = simplify['eyes'];
    const subjectQuery = payload.subject?.trim() || payload.id?.trim() || '';
    const ref = subjectQuery ? runtime.TrainingReferences.find(subjectQuery) : null;
    const mode = ref?.item.body === 'blocky' ? 'boxes' : 'planar';

    runtime.ArtEyeFinder.withArtEye(paths.artFile, eyes, (artEye) =>
      runtime.BlenderRunner.run(simplifyBlender, simplifyBlender.script ?? '', {
        input_glb: paths.detailedGlb, output_json: paths.simplifyJson, output_glb: paths.simplifyGlb,
        ...artEye, eyes, ...(simplify.parameters ?? {}), mode,
      }),
    );

    const trellisBlender = trellisAtlas['blender'] as BlenderConfig;
    runtime.BlenderRunner.run(trellisBlender, trellisBlender.script ?? '', {
      model_glb: paths.detailedGlb, output_image: paths.trellisAtlas,
    });

    const simplifyDoc = JSON.parse(readFileSync(paths.simplifyJson, 'utf8')) as { readonly groundOffset?: readonly number[] };
    const groundOffset = Array.isArray(simplifyDoc.groundOffset) ? simplifyDoc.groundOffset : [0, 0, 0];
    const atlasBlender = atlas['blender'] as BlenderConfig;
    runtime.ArtEyeFinder.withArtEye(paths.artFile, eyes, (artEye) =>
      runtime.BlenderRunner.run(atlasBlender, atlasBlender.bake_script ?? '', {
        detailed_glb: paths.detailedGlb, trellis_atlas: paths.trellisAtlas, simple_glb: paths.simplifyGlb,
        ground_offset: groundOffset, output_image: paths.atlasImage, output_uv_json: paths.atlasUv,
        ...artEye, eyes, ...(atlas['bake'] as Record<string, unknown>), colour_calibration: atlas['colour_calibration'],
      }),
    );

    const texturizeBlender = texturize['blender'] as BlenderConfig;
    runtime.BlenderRunner.run(texturizeBlender, texturizeBlender.apply_script ?? '', {
      input_glb: paths.simplifyGlb, atlas_image: paths.atlasImage, uv_json: paths.atlasUv,
      output_glb: paths.texturizedGlb, detailed_glb: paths.detailedGlb, trellis_input: paths.artFile, ground_offset: groundOffset,
    });

    const plinthBlender = plinth['blender'] as BlenderConfig;
    runtime.BlenderRunner.run(plinthBlender, plinthBlender.script ?? '', {
      input_mesh: paths.simplifyJson, input_glb: paths.texturizedGlb,
      output_glb: paths.plinthGlb, output_json: paths.plinthJson, ...(plinth.parameters ?? {}),
    });
  }

  private async runStage4(runtime: PipelineRuntime, payload: BuildKitPayload, paths: WorkPaths): Promise<void> {
    const unfold = this.pipelineService.getStep('s4-step-1');
    const sheets = this.pipelineService.getStep('s4-step-2');
    const unfoldBlender = unfold['blender'] as BlenderConfig;
    const unfoldParams = unfold.parameters ?? {};

    runtime.BlenderRunner.run(unfoldBlender, unfoldBlender.unfold_script ?? '', {
      input_mesh: paths.plinthJson, output_net: paths.netJson,
      target_size_mm: unfoldParams['target_size_mm'], weld_distance_mm: unfoldParams['weld_distance_mm'],
      min_face_area_mm2: unfoldParams['min_face_area_mm2'], flatten_iterations: unfoldParams['flatten_iterations'],
      piece_max_width_mm: unfoldParams['piece_max_width_mm'], piece_max_height_mm: unfoldParams['piece_max_height_mm'],
      piece_compactness: unfoldParams['piece_compactness'],
    });

    const sheetsBlender = sheets['blender'] as BlenderConfig;
    const sheetsParams = sheets.parameters ?? {};
    runtime.BlenderRunner.run(sheetsBlender, sheetsBlender.render_script ?? '', {
      input_net: paths.netJson, output_dir: paths.rendersDir, output_renders: paths.rendersJson, image_size_px: sheetsParams['image_size_px'],
    });

    const net = JSON.parse(readFileSync(paths.netJson, 'utf8')) as NetDocument;
    const renders = JSON.parse(readFileSync(paths.rendersJson, 'utf8')) as unknown;
    const { language, texts } = this.loadTranslations(runtime.WorkspacePaths.appRoot);
    const textures = new runtime.PageTextures({
      blender: sheetsBlender, modelPath: paths.plinthGlb, netPath: paths.netJson, directory: paths.texturesDir, settings: sheetsParams,
    });

    try {
      await runtime.Booklet.build(
        net, renders, sheetsParams, texts,
        { name: this.resolveDisplayName(payload, language), dimensions: net.dimensionsMm.map((side) => Math.round(side)).join(' x ') },
        paths.pdfPath, textures.bake,
      );
    } finally {
      textures.discard();
    }
  }

  private async runStage5(runtime: PipelineRuntime, paths: WorkPaths): Promise<unknown> {
    const assemblyStep = this.pipelineService.getStep('s5-step-1');
    const rawNet = JSON.parse(readFileSync(paths.netJson, 'utf8')) as NetDocument;
    const source: NetDocument = { ...rawNet, pieces: rawNet.pieces.filter((piece) => !piece.isPlinth) };
    const triangles = await runtime.GlbColourReader.read(paths.plinthGlb, source.meshScale * MM_PER_METRE);
    const geometries = runtime.AssemblyBuilder.faceGeometries(source);
    const colours = runtime.FaceColourAssigner.assign(geometries, triangles);
    return runtime.AssemblyBuilder.compose(source, geometries, colours, assemblyStep.parameters ?? {});
  }

  private loadTranslations(appRoot: string): { readonly language: string; readonly texts: unknown } {
    const config = this.pipelineService.getConfig();
    const language = typeof config.workspace?.['sheet_language'] === 'string' ? config.workspace['sheet_language'] : 'pt';
    const relPath = typeof config.workspace?.['sheet_translations'] === 'string' ? config.workspace['sheet_translations'] : 'scripts/stage-4/sheet-translations.json';
    const file = join(appRoot, relPath);
    const catalogue = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const texts = catalogue[language] ?? catalogue['pt'];
    if (!texts) throw new Error(`No sheet translation for language '${language}' in ${file}`);
    return { language, texts };
  }

  private resolveDisplayName(payload: BuildKitPayload, language: string): string {
    if (typeof payload.displayName === 'string' && payload.displayName.trim().length > 0) return payload.displayName.trim();
    if (typeof payload.displayName === 'object' && payload.displayName !== null) {
      const candidate = language === 'en' ? payload.displayName.en ?? payload.displayName.pt : payload.displayName.pt ?? payload.displayName.en;
      if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim();
    }
    return payload.subject?.trim() || payload.id?.trim() || 'Papikapi';
  }

  private createJobId(id?: string): string {
    const clean = (id || '').toLowerCase().trim().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    const suffix = randomUUID().slice(0, 8);
    return clean ? `${clean}-${suffix}` : `kit-${suffix}`;
  }

  private decodeBase64(raw: string, fieldName: string): Buffer {
    if (typeof raw !== 'string' || raw.trim().length === 0) throw new BadRequestException(`${fieldName} is required`);
    const buffer = Buffer.from(raw.trim().replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (buffer.length === 0) throw new BadRequestException(`${fieldName} is empty`);
    return buffer;
  }

  private buildPaths(workDir: string): WorkPaths {
    return {
      detailedGlb: join(workDir, 'detailed.glb'), artFile: join(workDir, 'art.png'),
      simplifyJson: join(workDir, 'simplify.json'), simplifyGlb: join(workDir, 'simplify.glb'),
      trellisAtlas: join(workDir, 'trellis-atlas.png'), atlasImage: join(workDir, 'atlas.png'),
      atlasUv: join(workDir, 'atlas-uv.json'), texturizedGlb: join(workDir, 'texturized.glb'),
      plinthGlb: join(workDir, 'plinth.glb'), plinthJson: join(workDir, 'plinth.json'),
      netJson: join(workDir, 'net.json'), rendersDir: join(workDir, 'renders'),
      rendersJson: join(workDir, 'renders', 'renders.json'), texturesDir: join(workDir, 'textures'),
      pdfPath: join(workDir, 'booklet.pdf'),
    };
  }

  private async loadRuntime(): Promise<PipelineRuntime> {
    const [b, tr, wp, ae, bk, pt, ab, fc, gc] = await Promise.all([
      import(SCRIPTS.blenderRunner), import(SCRIPTS.trainingRefs), import(SCRIPTS.workspacePaths),
      import(SCRIPTS.artEyeFinder), import(SCRIPTS.booklet), import(SCRIPTS.pageTextures),
      import(SCRIPTS.assemblyBuilder), import(SCRIPTS.faceColour), import(SCRIPTS.glbColour),
    ]);
    return {
      BlenderRunner: b.BlenderRunner, TrainingReferences: tr.TrainingReferences, WorkspacePaths: wp.WorkspacePaths,
      ArtEyeFinder: ae.ArtEyeFinder, Booklet: bk.Booklet, PageTextures: pt.PageTextures,
      AssemblyBuilder: ab.AssemblyBuilder, FaceColourAssigner: fc.FaceColourAssigner, GlbColourReader: gc.GlbColourReader,
    };
  }
}
