export const nome = 'help';

export async function run(ctx) {
  await ctx.reply({
    text: [
      '*Mila Bot — comandos*',
      '',
      '• `!fig` — cria figurinha de uma imagem ou figurinha animada sem som de um GIF/vídeo (até 10 segundos).',
      '• `!figsom` — cria uma figurinha animada com áudio sincronizado, por até 10 segundos. Se o vídeo tiver 10 segundos ou mais, usa os primeiros 10 segundos de imagem e áudio.',
      '',
      'Envie a mídia com o comando na legenda ou responda à mídia com `!fig` ou `!figsom`.',
      'Limites de envio: imagens até 10 MB e vídeos até 15 MB.',
      'Use `!help` para ver esta lista.',
    ].join('\n'),
  });
}
