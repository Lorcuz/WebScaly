import { Anime4KPipeline, Conv2dPipelineDescriptor } from '../../interfaces';
// WebScaly: compiled pipelines are shared per device (see src/core/pipeline-cache.ts).
import { cachedStage } from '../../../../../core/pipeline-cache';

/**
 * Conv2d pipeline
 *    Takes in n input textures output texture. All input textures and output texture
 * have the same dimensions.
*/
export class Conv2d implements Anime4KPipeline {
  outputTexture: GPUTexture;

  pipeline: GPUComputePipeline;

  bindGroup: GPUBindGroup;

  name: string;

  /**
   * Creates an instance of Conv2d.
   *
   * @param {Object} options - The options for the Conv2d pipeline.
   * @param {GPUDevice} options.device - The GPU device to use for
   * creating textures and shader modules.
   * @param {GPUTexture[]} options.inputTextures - The input textures for the pipeline.
   * All input textures must have the same dimensions.
   * @param {string} options.shaderWGSL - The shader code in WGSL format.
   * @param {string} [options.name='conv2d'] - The name of the pipeline. Defaults to 'conv2d'.
   *
   * @throws {Error} Will throw an error if no input textures are provided.
   * @throws {Error} Will throw an error if the shader is not defined.
   */
  constructor({
    device,
    inputTextures,
    shaderWGSL,
    name = 'conv2d',
  }: Conv2dPipelineDescriptor) {
    this.name = name;
    const inputLength = inputTextures.length;
    if (inputLength === 0) {
      throw Error(`${name}: 0 input textures for conv2d.`);
    }

    if (shaderWGSL === undefined) {
      throw Error(`${name}: shader not defined.`);
    }

    // input textures and output texture must have the same dimensions,
    // so the output size are assigned the same dimension as the first input
    // texture.
    this.outputTexture = device.createTexture({
      label: `${name}: conv2d_texture`,
      size: [inputTextures[0].width, inputTextures[0].height, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });
    // WebScaly: the module, layout and pipeline depend only on the shader and the number of inputs, so they
    // are compiled once per device; the output texture and bind group below stay per stage.
    const { layout: bindGroupLayout, pipeline } = cachedStage(device, `conv2d:${inputLength}:${shaderWGSL}`, () => {
      const shaderModule = device.createShaderModule({
        label: `${name}: conv2dModule`,
        code: shaderWGSL,
      });

      // BindGroupLayout
      const bindGroupLayoutEntries: GPUBindGroupLayoutEntry[] = [];
      for (let i = 0; i < inputLength; i += 1) {
        bindGroupLayoutEntries.push({
          binding: i,
          visibility: GPUShaderStage.COMPUTE,
          texture: {},
        });
      }
      bindGroupLayoutEntries.push({
        binding: inputLength,
        visibility: GPUShaderStage.COMPUTE,
        storageTexture: {
          access: 'write-only',
          format: 'rgba16float',
        },
      });
      const layout = device.createBindGroupLayout({
        label: `${name}: ${inputLength} to 1 convolution bind group layout`,
        entries: bindGroupLayoutEntries,
      });

      // Pipeline Layout
      const pipelineLayout = device.createPipelineLayout({
        label: `${name}: pipeline layout`,
        bindGroupLayouts: [layout],
      });

      // Pipeline
      return {
        layout,
        pipeline: device.createComputePipeline({
          label: `${name}: pipeline`,
          layout: pipelineLayout,
          compute: {
            module: shaderModule,
            entryPoint: 'computeMain',
          },
        }),
      };
    });
    this.pipeline = pipeline;

    // BindGroup
    const bindGroupEntries: GPUBindGroupEntry[] = [];
    for (let i = 0; i < inputLength; i += 1) {
      bindGroupEntries.push({
        binding: i,
        resource: inputTextures[i].createView(),
      });
    }
    bindGroupEntries.push({
      binding: inputLength,
      resource: this.outputTexture.createView(),
    });
    this.bindGroup = device.createBindGroup({
      label: `${name}: bind group`,
      layout: bindGroupLayout,
      entries: bindGroupEntries,
    });
  }

  updateParam(param: string, value: any): void {
    throw new Error('Method not implemented.');
  }

  pass(encoder: GPUCommandEncoder): void {
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(
      Math.ceil(this.outputTexture.width / 8),
      Math.ceil(this.outputTexture.height / 8),
    );
    pass.end();
  }

  getOutputTexture(): GPUTexture {
    return this.outputTexture;
  }
}
