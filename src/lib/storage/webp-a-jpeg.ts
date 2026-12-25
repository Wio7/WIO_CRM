/**
 * WhatsApp e Instagram solo reciben fotos JPG o PNG. Una WebP se convierte en
 * el navegador antes de subirla; el resto pasa igual. El fondo transparente
 * queda blanco, porque JPG no tiene transparencia.
 */
export async function webpAJpeg(file: File): Promise<File> {
  if (file.type !== "image/webp") return file;
  const imagen = await createImageBitmap(file);
  const lienzo = document.createElement("canvas");
  lienzo.width = imagen.width;
  lienzo.height = imagen.height;
  const ctx = lienzo.getContext("2d");
  if (!ctx) throw new Error("No se pudo convertir la foto. Usa JPG o PNG.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, lienzo.width, lienzo.height);
  ctx.drawImage(imagen, 0, 0);
  imagen.close();
  const blob = await new Promise<Blob | null>((listo) => lienzo.toBlob(listo, "image/jpeg", 0.9));
  if (!blob) throw new Error("No se pudo convertir la foto. Usa JPG o PNG.");
  return new File([blob], file.name.replace(/\.webp$/i, "") + ".jpg", { type: "image/jpeg" });
}
