import type { Scene } from "./types.js"

type SceneContent = Pick<Scene, "image" | "mockup" | "split">

/** Every image source a document can draw, without duplicates, in scene order. */
export function collectImageSources(scenes: readonly SceneContent[]): string[] {
  const sources = new Set<string>()

  function visit(scene: SceneContent) {
    if (scene.image?.src) sources.add(scene.image.src)
    const mockupImage = scene.mockup?.content?.image
    if (mockupImage?.src) sources.add(mockupImage.src)
    if (scene.split) {
      visit(scene.split.left)
      visit(scene.split.right)
    }
  }

  scenes.forEach(visit)
  return [...sources]
}
