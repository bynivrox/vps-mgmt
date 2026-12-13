# Build: docker compose build   (run from /opt/nivrox)

# --- front end: React + shadcn/ui (web/), built into static files
FROM node:24-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# --- back end: ASP.NET Core JSON API + login page
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY src/Nivrox/Nivrox.csproj Nivrox/
RUN dotnet restore Nivrox/Nivrox.csproj
COPY src/Nivrox/ Nivrox/
RUN dotnet publish Nivrox/Nivrox.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
RUN mkdir -p /data && chown app:app /data
COPY --from=build /app .
COPY --from=web /web/dist ./wwwroot
USER app
ENV ASPNETCORE_URLS=http://+:8080 \
    DATA_DIR=/data \
    DOTNET_gcServer=0
EXPOSE 8080
VOLUME /data
ENTRYPOINT ["dotnet", "Nivrox.dll"]
